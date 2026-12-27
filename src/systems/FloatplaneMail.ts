/**
 * S504 [V3] Floatplane mail run. A scripted mail floatplane (one merged
 * mesh, floats + pontoons) shuttles the pier roads (436, 646) to the Fortuna
 * Airstrip (-450, 1982) carrying 4 mail bags, dwelling at each end.
 * Board for $10 and ride (player rides with the airframe); charter for
 * $25 and fly a real Pelican (via Planes.debugPlace) through 5 air
 * gates in 5 minutes for 200-450 dollars. Water landings count as float
 * landings; a land landing on floats costs $25. 06:00-20:00 only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { SEA_Y } from '../entities/Boat';

const PIER: [number, number] = [436, 646]; // own berth: (262, 640) is the ferry's
const STRIP: [number, number] = [-450, 1982];
const CRUISE = 52; // m/s along the route
const DWELL = 28; // s at each terminal
const FARE = 10, CHARTER_COST = 25, CHARTER_TIME = 300, MAX_DIST = 600;
const _v = new THREE.Vector3();
const _m = new THREE.Matrix4(); const _q = new THREE.Quaternion(); const _e = new THREE.Euler();
const _s = new THREE.Vector3();

function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  const c = new THREE.Color(hex); const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  g.rotateY(ry); g.translate(x, y, z);
  return g;
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 8): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg);
  const c = new THREE.Color(hex); const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  g.translate(x, y, z);
  return g;
}

export class FloatplaneMail implements System {
  private group = new THREE.Group();
  private plane!: THREE.Group;
  private prop!: THREE.Mesh;
  private bags!: THREE.InstancedMesh;
  private gates!: THREE.InstancedMesh;
  private panel: HTMLDivElement;
  private pos = new THREE.Vector3(...PIER, 6);
  private seg = 0; private dir = 1; private dwellT = 0; private distAlong = 0;
  private ride: boolean | null = null; // null idle, true riding, false charter
  private charter = false; private charterT = 0; private gateIdx = 0; private charterPlane: any = null;
  private lastPlanePos = new THREE.Vector3(); private lastOnWater = false;
  private gatesHit = 0; private active = false; private visible = false;
  private gatePts: { x: number; y: number; z: number }[] = [];
  private panelOpen = false;

  constructor(private game: Game) {
    (game as any).floatplane = this;
    this.group.name = 'floatplane-mail';
    this.buildPlane();
    this.buildGates();
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:relative;display:none;background:rgba(8,18,30,.92);border:1px solid #ffd45a;border-radius:10px;padding:12px 14px;color:#fff;font:14px system-ui;pointer-events:auto';
    const title = document.createElement('div'); title.textContent = 'BAYLINE MAIL FLOATPLANE'; title.style.fontWeight = '700'; title.style.color = '#ffd45a'; title.style.marginBottom = '8px';
    const mk = (label: string, fn: () => void) => { const b = document.createElement('button'); b.textContent = label; b.style.cssText = 'display:block;width:100%;margin:5px 0;padding:9px;border-radius:8px;border:0;background:#ffd45a;font-weight:700;cursor:pointer'; b.onclick = fn; return b; };
    this.panel.append(title, mk(`Ride to the other end - ${FARE} dollars`, () => this.startRide()));
    this.panel.appendChild(mk(`Charter the Pelican - ${CHARTER_COST} dollars, fly 5 gates`, () => this.startCharter()));
    const close = document.createElement('button'); close.textContent = 'Close'; close.style.cssText = 'display:block;width:100%;margin:5px 0;padding:7px;border-radius:8px;border:0;background:#334455;color:#fff;cursor:pointer';
    close.onclick = () => this.closePanel();
    this.panel.appendChild(close);
    try { game.hud.region('bc').appendChild(this.panel); } catch { document.body.appendChild(this.panel); }
    game.bus.on('playerDied', () => { if (this.charter) this.endCharter(true); if (this.ride) this.endRide(true); });
  }

  private routePts(): { x: number; y: number; z: number }[] {
    const g = this.game;
    const stripY = Math.max(g.city.heightAt(STRIP[0], STRIP[1]), 0) + 9;
    return [
      { x: PIER[0], y: 7, z: PIER[1] },
      { x: 180, y: 55, z: 900 },
      { x: -80, y: 85, z: 1250 },
      { x: -320, y: 75, z: 1650 },
      { x: STRIP[0], y: stripY, z: STRIP[1] },
    ];
  }

  private buildPlane() {
    const parts: THREE.BufferGeometry[] = [
      box(1.6, 1.4, 7.5, 0, 0.6, 0, 0xf2c14e), // fuselage
      box(1.7, 0.9, 1.2, 0, 1.25, -2.6, 0x7fd0ff), // cockpit glass
      box(9.6, 0.16, 1.7, 0, 1.15, 0.4, 0xd84a3a), // wing
      box(3.6, 0.14, 1.3, 0, 0.9, -3.6, 0xd84a3a), // tailplane
      box(0.14, 1.5, 1.3, 0, 1.3, -3.6, 0xd84a3a), // fin
      cyl(0.55, 0.55, 1.5, 0, 0.6, 4.2, 0x333333), // nose spinner hub
      box(0.7, 0.5, 4.2, -1.15, -0.35, -0.2, 0xf5f5f5), // float L
      box(0.7, 0.5, 4.2, 1.15, -0.35, -0.2, 0xf5f5f5), // float R
      box(0.7, 0.5, 3.4, 0, -0.55, -1.6, 0xf5f5f5), // centre float
      box(1.0, 0.35, 1.4, 0, 1.9, 0.2, 0xffffff), // cargo hatch
    ];
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    const mesh = new THREE.Mesh(merged ?? new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial({ vertexColors: true }));
    mesh.castShadow = false; mesh.matrixAutoUpdate = false;
    this.plane = new THREE.Group(); this.plane.name = 'mail-floatplane';
    this.plane.add(mesh);
    const propGeo = new THREE.BoxGeometry(0.22, 3.2, 0.12); propGeo.translate(0, 0, 4.55);
    this.prop = new THREE.Mesh(propGeo, new THREE.MeshLambertMaterial({ color: 0x222222 }));
    this.prop.matrixAutoUpdate = false;
    this.plane.add(this.prop);
    // 4 mail bags slung under the wing
    const bagGeo = new THREE.BoxGeometry(1.1, 0.8, 1.3);
    this.bags = new THREE.InstancedMesh(bagGeo, new THREE.MeshLambertMaterial({ color: 0x8a6a3b }), 4);
    this.bags.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.bags.matrixAutoUpdate = false;
    for (let i = 0; i < 4; i++) _m.compose(_v.set(-2.6 + i * 1.7, -0.75, 0.4), _q.identity(), _s.set(1, 1, 1)), this.bags.setMatrixAt(i, _m);
    this.bags.instanceMatrix.needsUpdate = true;
    this.plane.add(this.bags);
    this.group.add(this.plane);
  }

  private buildGates() {
    const pts = this.routePts();
    this.gatePts = [];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      for (const t of [0.3, 0.55, 0.8]) this.gatePts.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t + 6, z: a.z + (b.z - a.z) * t });
    }
    this.gatePts = this.gatePts.slice(0, 5);
    const ring = new THREE.TorusGeometry(13, 0.45, 6, 24);
    this.gates = new THREE.InstancedMesh(ring, new THREE.MeshBasicMaterial({ color: 0xffd45a, transparent: true, opacity: 0.85 }), this.gatePts.length);
    this.gates.matrixAutoUpdate = false;
    for (let i = 0; i < this.gatePts.length; i++) _m.compose(_v.set(this.gatePts[i].x, this.gatePts[i].y, this.gatePts[i].z), _q.setFromEuler(_e.set(Math.PI / 2, 0, 0)), _s.set(1, 1, 1)), this.gates.setMatrixAt(i, _m);
    this.gates.instanceMatrix.needsUpdate = true;
    this.group.add(this.gates);
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 6 && h < 20; }

  private nearTerminal(): 0 | 1 | -1 {
    const p = this.game.player.position;
    if (this.dwellT > 0) {
      const end = this.dir > 0 ? (this.seg >= this.routePts().length - 1 ? 1 : -1) : (this.seg <= 0 ? 0 : -1);
      if (end >= 0 && Math.hypot(p.x - this.pos.x, p.z - this.pos.z) < 14) return end as 0 | 1;
    }
    return -1;
  }

  private openPanel() {
    if (this.panelOpen || this.ride || this.charter || this.game.dead || (this.game as any).flying) return;
    if (this.game.player.cash < FARE) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Floatplane fare is ${FARE} dollars` }); return; }
    this.panelOpen = true; this.panel.style.display = 'block';
  }
  private closePanel() { this.panelOpen = false; this.panel.style.display = 'none'; }

  private startRide() {
    const g = this.game;
    if (g.player.cash < FARE) { this.closePanel(); return; }
    g.bus.emit('cash', { amount: -FARE, reason: 'floatplane fare' });
    this.closePanel(); this.ride = true;
    g.player.mesh.visible = false;
    g.hud.toast('FLOATPLANE MAIL RUN', `Next stop: ${this.dir > 0 ? 'Fortuna Airstrip' : 'the pier'}`, 4);
    g.bus.emit('toast', { big: 'FLOATPLANE MAIL RUN', small: 'Riding with the mail plane' });
  }
  private endRide(forced = false) {
    const g = this.game; this.ride = null;
    const end = this.routePts()[this.dir > 0 ? this.routePts().length - 1 : 0];
    const py = g.city.isWater(end.x, end.z) ? (g.city.waterLevel(end.x, end.z) ?? 0) + 1 : Math.max(g.city.heightAt(end.x, end.z), 0) + 0.1;
    g.player.body.setEnabled(true);
    g.player.body.setTranslation({ x: end.x + 4, y: py + 1.1, z: end.z }, true);
    g.player.position.set(end.x + 4, py, end.z); g.player.velocity.set(0, 0, 0); g.player.mesh.visible = true;
    if (!forced) g.hud.toast('ARRIVED', `Welcome to ${this.dir > 0 ? 'Fortuna Airstrip' : 'the pier'}`, 4);
  }

  private startCharter() {
    const g = this.game;
    if (g.player.cash < CHARTER_COST) { this.closePanel(); return; }
    const planes: any = (g as any).planes;
    if (!planes?.debugPlace) { this.closePanel(); g.bus.emit('toast', { big: 'NO PELICAN AVAILABLE', small: 'Try again in a moment' }); return; }
    g.bus.emit('cash', { amount: -CHARTER_COST, reason: 'floatplane charter' });
    this.closePanel();
    this.charter = true; this.charterT = CHARTER_TIME; this.gateIdx = 0; this.gatesHit = 0;
    const wy = g.city.waterLevel(PIER[0], PIER[1]) ?? SEA_Y;
    this.charterPlane = planes.debugPlace('pelican', PIER[0], wy + 1.2, PIER[1], Math.PI, 0);
    this.lastPlanePos.set(PIER[0], wy + 1.2, PIER[1]);
    g.bus.emit('toast', { big: 'CHARTER STARTED', small: 'Fly through the 5 gold gates in order' });
  }

  private endCharter(forced: boolean) {
    const g = this.game; const was = this.charterPlane;
    this.charter = false; this.charterPlane = null;
    if (!was) return;
    const onWater = this.lastOnWater && g.city.isWater(this.lastPlanePos.x, this.lastPlanePos.z);
    if (forced) { g.bus.emit('toast', { big: 'CHARTER ENDED', small: 'No payout' }); return; }
    if (this.gateIdx >= this.gatePts.length) {
      const pay = 200 + Math.round(250 * (this.charterT / CHARTER_TIME));
      g.bus.emit('cash', { amount: pay, reason: 'floatplane charter' });
      g.bus.emit('toast', { big: `CHARTER COMPLETE +$${pay}`, small: onWater ? 'Clean float landing' : 'All gates flown' });
    } else if (!onWater) {
      g.bus.emit('cash', { amount: -25, reason: 'land landing on floats' });
      g.bus.emit('toast', { big: 'LAND LANDING ON FLOATS', small: 'Cost 25 dollars - water only' });
    } else {
      g.bus.emit('toast', { big: 'CHARTER SHORT', small: `Only ${this.gateIdx} of ${this.gatePts.length} gates flown` });
    }
  }

  update(dt: number) {
    const g = this.game;
    this.active = this.inHours();
    const cam = g.gfx.camera.position;
    const nearRoute = Math.hypot(cam.x - this.pos.x, cam.z - this.pos.z) < MAX_DIST;
    this.visible = this.active && (nearRoute || this.ride === true || this.charter);
    this.group.visible = this.visible;
    if (!this.visible) { if (this.panelOpen) this.closePanel(); return; }

    if (this.charter) this.updateCharter(dt);
    else this.updateScripted(dt);
    this.prop.rotation.z += dt * 28;
    this.prop.updateMatrix();
    this.plane.position.copy(this.pos);
    const next = this.peekNext();
    if (next) {
      const yaw = Math.atan2(next.x - this.pos.x, next.z - this.pos.z);
      this.plane.rotation.set(0, yaw, 0);
      const pitch = clampPitch(Math.atan2(next.y - this.pos.y, Math.hypot(next.x - this.pos.x, next.z - this.pos.z)));
      this.plane.rotation.x = pitch;
    }
    this.plane.updateMatrix();
    // gates glow pulse only while chartering or near
    const pulse = this.charter ? 0.85 + 0.15 * Math.sin(g.time * 6) : 0.6;
    (this.gates.material as THREE.MeshBasicMaterial).opacity = pulse;
    this.gates.visible = this.charter || this.ride !== null || Math.hypot(g.player.position.x - this.pos.x, g.player.position.z - this.pos.z) < 80;
  }

  private peekNext(): { x: number; y: number; z: number } | null {
    const pts = this.routePts();
    if (this.dwellT > 0) return null;
    return pts[Math.min(pts.length - 1, Math.max(0, this.seg + this.dir))];
  }

  private updateScripted(dt: number) {
    const g = this.game;
    if (this.dwellT > 0) {
      this.dwellT -= dt;
      // riding player stays glued
      if (this.ride === true) this.glued();
      if (!this.ride && this.dwellT > 0) {
        const term = this.nearTerminal();
        if (term >= 0 && !g.player.vehicle) (g as any).interact?.line?.('Mail plane: fly along or send a parcel');
        if (term >= 0 && g.input.pressed('KeyE') && !g.player.vehicle) this.openPanel();
      }
      return;
    }
    const pts = this.routePts();
    const target = pts[this.seg + this.dir];
    if (!target) { this.dwellT = DWELL; this.seg = this.dir > 0 ? pts.length - 1 : 0; return; }
    const d = _v.copy(target).sub(this.pos);
    const dist = d.length();
    const step = CRUISE * dt;
    if (dist <= step) {
      this.pos.copy(target); this.seg += this.dir;
      if (this.seg >= pts.length - 1 || this.seg <= 0) {
        this.dwellT = DWELL;
        if (this.ride === true) { this.ride = null; const forced = false; this.endRide(forced); }
        this.dir = this.seg >= pts.length - 1 ? -1 : 1;
      }
    } else {
      this.pos.addScaledVector(d.multiplyScalar(1 / dist), step);
    }
    if (this.ride === true) this.glued();
  }

  private glued() {
    const g = this.game;
    g.player.position.copy(this.pos);
    g.player.body.setTranslation({ x: this.pos.x, y: this.pos.y + 1.1, z: this.pos.z }, false);
  }

  private updateCharter(dt: number) {
    const g = this.game;
    this.charterT -= dt;
    const pl: any = (g as any).planes?.flying;
    if (!pl || pl !== this.charterPlane) { // player exited (or force-exited)
      if (this.charterT > 0 && this.charter) this.endCharter(false);
      return;
    }
    this.lastPlanePos.copy(pl.position);
    this.lastOnWater = !!pl.onWater;
    if (this.charterT <= 0) { g.bus.emit('toast', { big: 'CHARTER TIME UP', small: 'Land to finish' }); this.charter = false; this.charterPlane = null; return; }
    if (this.gateIdx < this.gatePts.length) {
      const gp = this.gatePts[this.gateIdx];
      if (Math.hypot(pl.position.x - gp.x, pl.position.y - gp.y, pl.position.z - gp.z) < 16) {
        this.gateIdx++; this.gatesHit++;
        g.bus.emit('toast', { big: `GATE ${this.gateIdx}/${this.gatePts.length}`, small: 'Nice flying' });
      }
    }
  }

  debug() {
    return { active: this.active, visible: this.visible, planes: 1, bags: 4, chartering: this.charter, gates: this.gateIdx, riding: this.ride === true, dwell: this.dwellT > 0 };
  }
}
function clampPitch(a: number) { return Math.max(-0.35, Math.min(0.35, a)); }
