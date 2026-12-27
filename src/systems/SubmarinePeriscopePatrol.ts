import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 1550, CZ = 780;
const NEAR = 300;
const ROUND_T = 300;
const NEED = 4;
const VIEW = 55, HALF = 0.55;
const SEA_FALLBACK = -0.6;

interface Boat { mesh: THREE.Group; cone: THREE.Mesh; coneMat: THREE.MeshBasicMaterial; cx: number; cz: number; r: number; speed: number; phase: number; x: number; z: number; yaw: number }
interface Wp { x: number; z: number; h: InstHandle; done: boolean }

function part(geo: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (ry) { const e = new THREE.Euler(0, ry, 0); g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(e)); }
  g.translate(x, y, z);
  return g;
}
function merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  return geo;
}

export class SubmarinePeriscopePatrol implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private homeX = CX; private homeZ = CZ; private homeY = SEA_FALLBACK;
  private sub!: THREE.Group;
  private periTip!: THREE.Mesh;
  private boats: Boat[] = [];
  private wps: Wp[] = [];
  private groundY = 0.4;
  private running = false;
  private timeLeft = 0; private got = 0; private idx = 0;
  private surfaced = false; private depth = 3.5; // depth below surface
  private sx = CX; private sz = CZ; private sy = SEA_FALLBACK;
  private acc = 0; private sightCd = 0; private spotted = false;
  private prevOpen = false;
  private geos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).submarinePeriscopePatrol = this;
    this.group.name = 'submarine-periscope-patrol';
    this.game.gfx.scene.add(this.group);
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.groundY = y; } catch { /* flat fallback */ }
    const home = this.findWater(CX, CZ);
    if (home) { this.homeX = home.x; this.homeZ = home.z; this.homeY = home.y; }
    this.sx = this.homeX; this.sz = this.homeZ; this.sy = this.homeY - this.depth;
    this.buildStall();
    this.buildSub();
    this.buildBoats();
    this.buildWaypoints();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aeeaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* HUD optional */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false, 'lost'); });
  }

  busy() { return this.running; }

  private waterY(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* dry */ }
    return SEA_FALLBACK;
  }
  private isWater(x: number, z: number): boolean {
    try { return this.game.city.isWater(x, z); } catch { return false; }
  }
  private findWater(cx: number, cz: number): { x: number; z: number; y: number } | null {
    if (this.isWater(cx, cz)) return { x: cx, z: cz, y: this.waterY(cx, cz) };
    for (let r = 20; r <= 420; r += 20) for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2, x = cx + Math.sin(a) * r, z = cz + Math.cos(a) * r;
      if (this.isWater(x, z)) return { x, z, y: this.waterY(x, z) };
    }
    return null;
  }
  private findWaterNear(cx: number, cz: number): { x: number; z: number; y: number } {
    const w = this.findWater(cx, cz);
    return w ?? { x: cx, z: cz, y: this.waterY(cx, cz) };
  }
  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 2; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private addHeat(n: number) {
    try { this.game.wanted?.addHeat(n); } catch { /* wanted not ready */ }
  }

  private buildStall() {
    const gy = this.groundY;
    props.add(this.group, 'stall', { x: CX, y: gy, z: CZ, text: 'PERISCOPE', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 4.5, y: gy, z: CZ + 1, color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX + 4.5, y: gy, z: CZ + 1, color: 0xffd23f });
    props.add(this.group, 'neon', { x: CX, y: gy + 4.2, z: CZ - 2.2, text: 'PERI', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX - 5.5, y: gy, z: CZ - 1.5, color: 0x35e0ff });
    props.add(this.group, 'pallets', { x: CX + 5.5, y: gy, z: CZ - 1.5, color: 0xd8b25a });
  }

  private buildSub() {
    this.sub = new THREE.Group();
    this.sub.name = 'peri-sub';
    const hullParts: THREE.BufferGeometry[] = [
      part(new THREE.CylinderGeometry(1.1, 1.1, 9, 12), 0, 0, 0, Math.PI / 2),
      part(new THREE.SphereGeometry(1.1, 12, 8), 0, 0, 4.5),
      part(new THREE.BoxGeometry(1.2, 1.1, 2.4), 0, 1.2, 0.6),
      part(new THREE.BoxGeometry(0.3, 2.2, 0.5), 0, 1.6, 0.6),
      part(new THREE.BoxGeometry(3.4, 0.25, 0.6), 0, 0.2, -1),
      part(new THREE.BoxGeometry(0.6, 0.25, 3.2), 0, 0.2, -1),
    ];
    const geo = merged(hullParts);
    if (geo) { this.geos.push(geo);
      const m = new THREE.Mesh(geo, mats.std({ color: 0x274a3a, roughness: 0.55, metalness: 0.55 }));
      m.castShadow = false; m.receiveShadow = false; this.sub.add(m);
    }
    this.periTip = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.5, 6), mats.uniqueBasic({ color: 0x66ffcc }));
    this.periTip.position.set(0, 2.8, 0.6);
    this.sub.add(this.periTip);
    this.group.add(this.sub);
  }

  private buildBoat(cx: number, cz: number, r: number, speed: number, phase: number, hull: number, accent: number): Boat {
    const g = new THREE.Group();
    const hullGeo = merged([
      part(new THREE.BoxGeometry(3.4, 1.1, 8), 0, 0.4, 0),
      part(new THREE.BoxGeometry(3.4, 0.5, 1.6), 0, 0.4, 4.4),
      part(new THREE.BoxGeometry(2.6, 1.3, 3), 0, 1.5, -0.6),
    ]);
    if (hullGeo) { this.geos.push(hullGeo); const m = new THREE.Mesh(hullGeo, mats.std({ color: hull, roughness: 0.6, metalness: 0.4 })); m.castShadow = false; g.add(m); }
    const mastGeo = merged([
      part(new THREE.CylinderGeometry(0.08, 0.08, 3.4, 6), 0, 3.2, -0.6),
      part(new THREE.BoxGeometry(1.6, 0.1, 0.1), 0, 4.6, -0.6),
    ]);
    if (mastGeo) { this.geos.push(mastGeo); const m = new THREE.Mesh(mastGeo, mats.std({ color: accent, roughness: 0.5, metalness: 0.5 })); m.castShadow = false; g.add(m); }
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 6), mats.uniqueBasic({ color: 0xffe9a0 }));
    lamp.position.set(0, 4.95, -0.6); g.add(lamp);
    const coneMat = mats.uniqueBasic({ color: 0xffd23f, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide });
    const cone = new THREE.Mesh(new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2), coneMat);
    cone.castShadow = false; cone.renderOrder = 3; g.add(cone);
    g.position.set(cx, this.waterY(cx, cz), cz);
    this.group.add(g);
    return { mesh: g, cone, coneMat, cx, cz, r, speed, phase, x: cx, z: cz, yaw: 0 };
  }

  private buildBoats() {
    this.boats.push(this.buildBoat(this.homeX + 40, this.homeZ + 30, 62, 0.16, 0, 0x8a2f28, 0xffd23f));
    this.boats.push(this.buildBoat(this.homeX - 40, this.homeZ - 30, 78, -0.12, 2.1, 0x2a4a7a, 0x35e0ff));
  }

  private buildWaypoints() {
    const offs: [number, number][] = [[70, 40], [-60, 80], [90, -60], [-80, -50]];
    for (const [dx, dz] of offs) {
      const w = this.findWaterNear(this.homeX + dx, this.homeZ + dz);
      const h = inst.add('ring', { x: w.x, y: w.y + 0.15, z: w.z, scale: 8, color: 0x35e0ff, owner: this.group });
      this.wps.push({ x: w.x, z: w.z, h, done: false });
    }
  }

  start() {
    if (this.running || this.disposed) return;
    this.running = true; this.timeLeft = ROUND_T; this.got = 0; this.idx = 0;
    this.acc = 0; this.sightCd = 0; this.spotted = false; this.surfaced = false; this.depth = 3.5;
    for (const w of this.wps) { w.done = false; w.h.setVisible(true); w.h.setColor(0x35e0ff); }
    try { this.game.bus.emit('mission', { kind: 'start', id: 'submarine-periscope-patrol', text: 'Visit 4 waypoints unseen' }); } catch { /* bus optional */ }
    this.game.hud?.toast('PERISCOPE PATROL', 'Stay deep in the cones - rise in the gaps');
  }

  stop(win: boolean, why = '') {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    if (win) {
      try { this.game.bus.emit('cash', { amount: PAY.big, reason: 'periscope patrol' }); } catch { /* */ }
      try { this.game.bus.emit('mission', { kind: 'pass', id: 'submarine-periscope-patrol' }); } catch { /* */ }
      this.game.hud?.toast('PATROL COMPLETE', `+${PAY.big} dollars - unseen`);
    } else {
      try { this.game.bus.emit('mission', { kind: 'fail', id: 'submarine-periscope-patrol' }); } catch { /* */ }
      this.game.hud?.toast('PATROL LOST', why || 'The cones kept you down');
    }
    for (const w of this.wps) w.h.setColor(0x35e0ff);
  }

  private stepBoat(b: Boat, t: number) {
    const a = b.phase + t * b.speed;
    const nx = b.cx + Math.sin(a) * b.r, nz = b.cz + Math.cos(a) * b.r;
    b.yaw = Math.atan2(nx - b.x, nz - b.z);
    b.x = nx; b.z = nz;
    const y = this.waterY(nx, nz);
    b.mesh.position.set(nx, y, nz);
    b.mesh.rotation.y = b.yaw;
    b.cone.position.set(0, 0.15, 0);
    b.cone.rotation.y = 0;
  }

  private coneCheck() {
    if (!this.running || this.sightCd > 0) return;
    if (this.depth > 1.6) { this.spotted = false; return; } // deep breaks contact
    for (const b of this.boats) {
      const dx = this.sx - b.x, dz = this.sz - b.z;
      const dist = Math.hypot(dx, dz);
      if (dist > VIEW) continue;
      const off = Math.atan2(dx, dz) - b.yaw;
      const wrapped = Math.atan2(Math.sin(off), Math.cos(off));
      if (Math.abs(wrapped) < HALF) {
        this.spotted = true; this.sightCd = 5;
        this.timeLeft -= 10;
        this.addHeat(10);
        b.coneMat.color.setHex(0xff4433);
        this.game.hud?.toast('SPOTTED', '-10 seconds - dive deep to break contact');
        return;
      }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dxc = cam.x - CX, dzc = cam.z - CZ;
    const near = dxc * dxc + dzc * dzc < NEAR * NEAR;
    // also stay live while a patrol is running (player may roam)
    const live = near || this.running;
    this.group.visible = live;
    if (!live) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const t = this.game.time;
    for (const b of this.boats) this.stepBoat(b, t);
    // cone colour recovers a second after a sighting
    if (this.sightCd <= 0) for (const b of this.boats) if (b.coneMat.color.getHex() === 0xff4433) b.coneMat.color.setHex(0xffd23f);
    const p = this.game.player?.position;
    if (this.running && p) {
      // depth: W / stick up rises, S / stick down dives; crouch also dives
      let want: number | null = null;
      try {
        const ax = this.game.input.axis('KeyS', 'KeyW');
        if (ax > 0) want = 0.5;
        else if (ax < 0) want = 3.5;
        if ((this.game.player as any).crouch) want = 3.5;
        if (this.game.input.pressed('KeyC')) want = 3.5;
        if (this.game.input.pressed('Space')) want = 0.5;
      } catch { /* input optional */ }
      if (want !== null) this.depth += (want - this.depth) * Math.min(1, d * 3);
      this.surfaced = this.depth < 1.6;
      this.sx = p.x; this.sz = p.z;
      this.sy = this.waterY(p.x, p.z) - this.depth;
      this.sub.position.set(this.sx, this.sy, this.sz);
      this.sub.rotation.y = this.game.player?.facing ?? 0;
      this.periTip.visible = this.surfaced;
      this.sightCd = Math.max(0, this.sightCd - d);
      this.timeLeft -= d;
      // waypoint: only counts surfaced and unseen (not in a cone this second)
      const w = this.wps[this.idx];
      if (w && !w.done) {
        const dist = Math.hypot(this.sx - w.x, this.sz - w.z);
        if (dist < 14) {
          if (this.surfaced && !this.spotted) {
            w.done = true; this.got++; this.idx++;
            w.h.setColor(0x3cdc5a);
            this.game.hud?.toast(`WAYPOINT ${this.got}/${NEED}`, 'Unseen - keep it up');
            if (this.got >= NEED) { this.stop(true); return; }
          } else if (!this.surfaced) {
            this.setHud(`PERI ${this.got}/${NEED} - ${Math.max(0, Math.ceil(this.timeLeft))}s - TOO DEEP - RISE`);
            this.wps[this.idx]?.h.setColor(0xffc833);
          }
        }
      }
      const next = this.wps[this.idx];
      if (next) { this.blip.x = next.x; this.blip.z = next.z; this.game.frameBlips.push(this.blip); }
      for (let i = 0; i < this.wps.length; i++) {
        const wp = this.wps[i];
        if (i !== this.idx && !wp.done) { const s = 8 + Math.sin(t * 2.4 + i) * 0.7; wp.h.set( wp.x, this.waterY(wp.x, wp.z) + 0.15, wp.z, s); }
      }
      if (this.wps[this.idx]) this.wps[this.idx].h.set(this.wps[this.idx].x, this.waterY(this.wps[this.idx].x, this.wps[this.idx].z) + 0.15, this.wps[this.idx].z, 8 + Math.sin(t * 3.4) * 1.2);
      this.setHud(`PERI ${this.got}/${NEED} - ${Math.max(0, Math.ceil(this.timeLeft))}s - ${this.surfaced ? 'SURFACED' : 'DEEP'}`);
      this.acc += d;
      if (this.acc >= 1) { this.acc = 0; this.coneCheck(); }
      if (this.timeLeft <= 0) { this.stop(false, 'Time ran out'); return; }
    } else {
      this.sub.position.set(this.homeX, this.homeY - 0.8 + Math.sin(t * 0.8) * 0.15, this.homeZ);
      this.sub.rotation.y = Math.sin(t * 0.15) * 0.4;
      this.periTip.visible = true;
      this.surfaced = false; this.depth = 3.5;
      this.setHud('');
      // start offer only in hours, near the stall (vehicleOk: also from a boat)
      const open = this.inHours();
      if (open !== this.prevOpen) this.prevOpen = open;
      if (open && !this.game.dead && p && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'submarine-periscope-patrol', x: CX, y: this.groundY + 1, z: CZ, r: 6, priority: 3, vehicleOk: true,
          label: `Periscope patrol - ${PAY.big} dollars for 4 unseen waypoints`,
          act: () => this.start(),
        });
      }
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, got: this.got, need: NEED, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), surfaced: this.surfaced, spotted: this.spotted, boats: this.boats.length, waypoints: this.wps.length, home: [Math.round(this.homeX), Math.round(this.homeZ)] };
  }

  dispose() {
    this.disposed = true;
    if (this.running) { this.running = false; this.setHud(''); }
    try { this.game.gfx.scene.remove(this.group); } catch { /* already gone */ }
    for (const w of this.wps) w.h.remove();
    for (const g of this.geos) g.dispose();
    for (const b of this.boats) { try { b.coneMat.dispose(); } catch { /* */ } }
    try { (this.periTip?.material as THREE.Material)?.dispose(); } catch { /* */ }
    this.hud?.remove();
    delete (this.game as any).submarinePeriscopePatrol;
  }
}
