import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 1351, CZ = 340, ROAD_Z = CZ - 11;
const NEAR = 300, CHASE_LEN = 240, BLIND_LEN = 20, VIEW = 28, HALF = 0.6;
const PAINT_COLORS = [0xff2e88, 0x2ee6ff, 0xffd23f, 0x8dff2e];

interface Cop {
  x: number; z: number; baseYaw: number; yaw: number;
  vehicle: Vehicle | null; mesh: THREE.Group | null;
  cone: THREE.Mesh; coneMat: THREE.MeshBasicMaterial;
  blindT: number; spotCd: number; colorIdx: number; alive: boolean;
}

const _m = new THREE.Matrix4(); const _color = new THREE.Color();

export class SplatterChase implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private cops: Cop[] = [];
  private paint: InstBatch | null = null;
  private startRing: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff2e88', size: 10 };
  private active = false; private disposed = false;
  private timeLeft = 0; private blinded = 0; private spotted = 0; private splats = 0;
  private tick = 0; private spawnIdx = 0;
  private ownGeos: THREE.BufferGeometry[] = []; private ownMats: THREE.Material[] = [];
  private gy = 0;

  constructor(private game: Game) {
    (game as any).splatterChase = this;
    this.group.name = 'splatter-chase';
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = Math.max(0.3, y); } catch { /* flat fallback */ }
    this.group.position.y = this.gy;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.paint = inst.batch('disc', 3, { owner: this.group });
    this.startRing = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 3, color: 0xff2e88, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ff9ec6;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 1.5, text: 'SPLAT', color: 0xff2e88 });
    props.add(this.group, 'stall', { x: CX - 30, z: CZ + 5, rotY: 0.4, text: 'PAINT', color: 0xff2e88 });
    props.add(this.group, 'stall', { x: CX + 30, z: CZ + 5, rotY: -0.4, text: 'PAINT', color: 0xff2e88 });
    props.add(this.group, 'cones', { x: CX - 14, z: CZ + 2, rotY: Math.PI / 2, color: 0xff6622 });
    props.add(this.group, 'crates', { x: CX + 8, z: CZ + 5, rotY: -0.25, color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 6, z: CZ + 4, color: 0xffd23f });
  }

  start() { if (!this.disposed && !this.active) this.startChase(); }

  private startChase() {
    if (this.active) return;
    this.active = true; this.timeLeft = CHASE_LEN; this.blinded = 0; this.spotted = 0; this.splats = 0; this.tick = 0;
    for (let i = 0; i < 3; i++) this.spawnCop();
    this.game.bus.emit('mission', { kind: 'start', id: 'splatter-chase', text: 'Paint the cops blind' });
    this.game.hud.toast('SPLATTER CHASE', `Blind 4 cops - ${CHASE_LEN / 60} minutes`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private copSpot(i: number): { x: number; z: number; yaw: number } {
    const xs = [CX - 35, CX, CX + 35];
    const z = ROAD_Z + (i % 2 ? 6.4 : -6.4);
    return { x: xs[(this.spawnIdx + i) % 3] + ((this.spawnIdx * 7) % 11 - 5), z, yaw: i % 2 ? Math.PI / 2 : -Math.PI / 2 };
  }

  private spawnCop() {
    if (this.cops.length >= 3) return;
    const s = this.copSpot(this.cops.length); this.spawnIdx++;
    const kind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
    let vehicle: Vehicle | null = null; let mesh: THREE.Group | null = null;
      try { vehicle = this.game.spawnVehicle?.(kind, new THREE.Vector3(s.x, this.gy + 0.9, s.z), s.yaw, 0x2244cc) ?? null; } catch { vehicle = null; }
    if (!vehicle) {
      mesh = new THREE.Group();
      const bodyGeo = new THREE.BoxGeometry(4.2, 0.9, 1.9); this.ownGeos.push(bodyGeo);
      const cabGeo = new THREE.BoxGeometry(2.2, 0.7, 1.7); this.ownGeos.push(cabGeo);
      mesh.add(new THREE.Mesh(bodyGeo, mats.std({ color: 0x2244cc, roughness: 0.4, metalness: 0.5 })));
      const cab = new THREE.Mesh(cabGeo, mats.std({ color: 0x111111, roughness: 0.2, metalness: 0.6 }));
      cab.position.set(-0.2, 0.75, 0); mesh.add(cab);
      mesh.position.set(s.x, 0.9, s.z); mesh.rotation.y = s.yaw; this.group.add(mesh);
    }
    const geo = new THREE.CircleGeometry(VIEW, 16, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
    this.ownGeos.push(geo);
    const coneMat = mats.uniqueBasic({ color: 0xff4444, transparent: true, opacity: 0.22, depthWrite: false });
    this.ownMats.push(coneMat);
    const cone = new THREE.Mesh(geo, coneMat); cone.position.set(s.x, 0.08, s.z); cone.rotation.y = s.yaw;
    cone.renderOrder = 2; this.group.add(cone);
    this.cops.push({ x: s.x, z: s.z, baseYaw: s.yaw, yaw: s.yaw, vehicle, mesh, cone, coneMat, blindT: 0, spotCd: 0, colorIdx: this.blinded % PAINT_COLORS.length, alive: true });
    this.paintPositions();
  }

  private paintPositions() {
    if (!this.paint) return;
    for (let i = 0; i < 3; i++) {
      const c = this.cops[i];
      if (c && c.blindT > 0) {
        _m.makeTranslation(c.x, this.gy + 0.12, c.z); this.paint.setMatrixAt(i, _m);
        this.paint.setColorAt(i, _color.setHex(PAINT_COLORS[c.colorIdx]));
      } else _m.makeTranslation(0, -10, 0), this.paint.setMatrixAt(i, _m);
    }
    this.paint.instanceMatrix.needsUpdate = true;
  }

  private nearestUnblinded(): Cop | null {
    const p = this.game.player.position; let best: Cop | null = null; let bd = 20 * 20;
    for (const c of this.cops) if (c.alive && c.blindT <= 0) {
      const d = (p.x - c.x) ** 2 + (p.z - c.z) ** 2; if (d < bd) { bd = d; best = c; }
    }
    return best;
  }

  private splat(cop: Cop) {
    if (!this.active || cop.blindT > 0) return;
    cop.blindT = BLIND_LEN; cop.colorIdx = this.splats % PAINT_COLORS.length; this.splats++;
    this.blinded++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'cop blinded' });
    this.game.hud.toast('SPLAT!', `Cop blinded - +${PAY.job} dollars (${this.blinded}/4)`);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_000.ogg', { volume: 0.6, position: new THREE.Vector3(cop.x, 1, cop.z) });
    this.paintPositions();
    if (this.blinded >= 4) { /* gig is paid on a clean escape below; keep painting for more PAY.job */ }
    if (this.cops.every((c) => c.blindT > 0)) {
      for (const c of this.cops) this.removeCop(c);
      this.cops.length = 0;
      for (let i = 0; i < 3; i++) this.spawnCop();
      this.game.hud.toast('FRESH COPS', 'More patrols on the lane');
    }
  }

  private removeCop(c: Cop) {
    if (c.vehicle && !c.vehicle.destroyed && this.game.player.vehicle !== c.vehicle) { try { this.game.removeVehicle(c.vehicle); } catch { /* gone */ } }
    if (c.mesh) this.group.remove(c.mesh);
    this.group.remove(c.cone); c.alive = false;
  }

  private endChase(win: boolean) {
    this.active = false;
    if (win && this.blinded >= 4 && this.spotted === 0) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'clean splatter escape' });
      this.game.hud.toast('CLEAN ESCAPE', `+${PAY.gig} dollars`);
    } else if (win) this.game.hud.toast('CHASE OVER', `${this.blinded} blinded, ${this.spotted} spotted`);
    else this.game.hud.toast('CHASE FAILED', 'The lane cleared out');
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'splatter-chase' });
    for (const c of this.cops) this.removeCop(c);
    this.cops.length = 0; this.paintPositions(); this.setHud('');
  }

  private spotCheck() {
    const p = this.game.player.position;
    for (const c of this.cops) {
      if (!c.alive) continue;
      c.spotCd -= 1; c.yaw = c.baseYaw + Math.sin(this.game.time * 0.7 + this.cops.indexOf(c) * 1.3) * 0.5;
      if (c.blindT > 0 || c.spotCd > 0) continue;
      const dx = p.x - c.x, dz = p.z - c.z, dist = Math.hypot(dx, dz);
      if (dist > VIEW) continue;
      const off = Math.atan2(dx, dz) - c.yaw;
      if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF) {
        c.spotCd = 8; this.spotted++; this.timeLeft -= 10;
        try { this.game.wanted?.addHeat(15); } catch { /* wanted optional */ }
        this.game.hud.toast('SPOTTED!', '-10 seconds, +15 heat');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5, position: new THREE.Vector3(c.x, 1, c.z) });
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.active; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    const h = this.game.gfx.timeOfDay;
    const open = h >= 17 && h < 23;
    const p = this.game.player.position;
    const nearStart = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (!this.active && open && nearStart && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'splatter-chase-start', x: CX, y: 1, z: CZ, r: 6, priority: 3, vehicleOk: true,
        label: `Start splatter chase - blind 4 cops`,
        act: () => this.startChase(),
      });
    } else if (!this.active && !open && nearStart && !this.game.dead) {
      this.setHud('SPLATTER CHASE opens 17:00-23:00');
    } else if (!this.active) this.setHud('');
    if (this.active) {
      this.timeLeft -= d;
      for (const c of this.cops) if (c.alive && c.blindT > 0) c.blindT -= d;
      this.tick += d;
      if (this.tick >= 1) { this.tick = 0; this.spotCheck(); this.paintPositions(); }
      for (const c of this.cops) {
        if (!c.alive) continue;
        c.cone.position.set(c.x, 0.08, c.z);
        c.cone.rotation.y = c.yaw;
        c.coneMat.color.setHex(c.blindT > 0 ? 0xff2e88 : 0xff4444);
        c.coneMat.opacity = c.blindT > 0 ? 0.12 : 0.22;
        if (c.vehicle) { const vp = c.vehicle.position; c.x = vp.x; c.z = vp.z; }
      }
      const target = this.nearestUnblinded();
      if (target && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'splatter-splat', x: target.x, y: 1, z: target.z, r: 20, priority: 4, vehicleOk: true,
          label: `Splat cop car - blind its cone`,
          act: () => this.splat(target),
        });
        this.blip.x = target.x; this.blip.z = target.z;
      } else { this.blip.x = CX; this.blip.z = CZ; }
      this.game.frameBlips.push(this.blip);
      const nearest = this.cops.find((c) => c.alive && c.blindT <= 0);
      this.setHud(`SPLAT ${this.blinded}/4 blinded - ${Math.max(0, Math.ceil(this.timeLeft))}s - ${nearest ? 'find a cone' : 'all blind!'}`);
      if (this.timeLeft <= 0) this.endChase(true);
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, blinded: this.blinded, cops: this.cops.length, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), spotted: this.spotted };
  }

  dispose() {
    this.disposed = true; this.active = false;
    for (const c of this.cops) this.removeCop(c);
    this.cops.length = 0;
    this.paint?.dispose(); this.startRing?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownGeos) g.dispose();
    for (const m of this.ownMats) m.dispose();
    this.hud?.remove();
    delete (this.game as any).splatterChase;
  }
}
