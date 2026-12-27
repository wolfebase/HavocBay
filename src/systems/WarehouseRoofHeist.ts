import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 458, CZ = -356;           // anchor / field, 20 m west of the old spot
const WX = 452, WZ = -356;           // warehouse centre: 20 x 14 m, east wall 30 m west of the x=492 road
const HW = 10, HD = 7, WALL_H = 7;
const NEAR = 300, VIEW = 13, HALF = 0.55, DURATION = 360, NEED = 3, CLIMB_T = 2.5;
const CLIMB_X = WX, CLIMB_Z = WZ + HD + 1.6;   // south wall face, 1.6 m off the wall
const START_X = 458, START_Z = -342;           // gate on the field, 34 m west of the road line
const SKYLIGHTS = [
  { x: WX - 5.5, z: WZ - 3.5 },
  { x: WX + 0.5, z: WZ + 0.5 },
  { x: WX + 5.5, z: WZ + 3.5 },
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Guard { model: CharacterModel; cone: THREE.Mesh; coneMat: THREE.MeshBasicMaterial; s: number; dir: number; phase: number; x: number; z: number; yaw: number; }

export class WarehouseRoofHeist implements System {
  static anchor = { x: CX, z: CZ, r: 150 }; // CX/CZ moved -20 m in x (see above)
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // gantry, neon, floodlight, crates, barrels: run only
  private geos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private rings!: InstBatch;
  private guards: Guard[] = [];
  private roofCol: RAPIER.Collider | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ff3b30', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'ground' | 'climbing' | 'roof' | 'down' = 'ground';
  private timeLeft = DURATION;
  private climbT = 0;
  private got = 0;
  private gy = 0;
  private coneAcc = 0;
  private inCone = false;
  private prevH = -1;

  constructor(private game: Game) {
    (game as any).warehouseRoofHeist = this;
    this.group.name = 'warehouse-roof-heist';
    this.runGroup.name = 'warehouse-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.gy = this.game.city?.heightAt?.(WX, WZ) ?? 0;
    this.buildWarehouse();
    this.buildDressing();
    this.buildGuards();
    this.buildRings();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private ground(x: number, z: number) { return this.game.city?.heightAt?.(x, z) ?? this.gy; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 2; }
  busy() { return this.active; }
  debug() { return { active: this.active, visible: this.group.visible, phase: this.phase, skylights: this.got, timeLeft: Math.round(this.timeLeft), inCone: this.inCone, guards: this.guards.length }; }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (ry) { const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry); g.applyQuaternion(q); }
    g.translate(x, y, z); parts.push(g); return g;
  }

  private buildWarehouse() {
    const walls: THREE.BufferGeometry[] = [];
    const roofParts: THREE.BufferGeometry[] = [];
    const y = this.gy;
    // four corrugated walls, 0.4 m thick
    this.box(walls, HW * 2 + 0.8, WALL_H, 0.4, WX, y + WALL_H / 2, WZ - HD);
    this.box(walls, HW * 2 + 0.8, WALL_H, 0.4, WX, y + WALL_H / 2, WZ + HD);
    this.box(walls, 0.4, WALL_H, HD * 2, WX - HW, y + WALL_H / 2, WZ);
    this.box(walls, 0.4, WALL_H, HD * 2, WX + HW, y + WALL_H / 2, WZ);
    // parapet + flat roof slab
    this.box(roofParts, HW * 2 + 0.8, 0.6, 0.5, WX, y + WALL_H + 0.3, WZ - HD);
    this.box(roofParts, HW * 2 + 0.8, 0.6, 0.5, WX, y + WALL_H + 0.3, WZ + HD);
    this.box(roofParts, 0.5, 0.6, HD * 2, WX - HW, y + WALL_H + 0.3, WZ);
    this.box(roofParts, 0.5, 0.6, HD * 2, WX + HW, y + WALL_H + 0.3, WZ);
    this.box(roofParts, HW * 2 + 0.8, 0.3, HD * 2 + 0.8, WX, y + WALL_H + 0.15, WZ);
    // trim strip along the south wall + roof vent + locked door plate
    this.box(roofParts, HW * 2, 0.5, 0.12, WX, y + WALL_H - 0.4, WZ + HD + 0.22);
    this.box(roofParts, 1.4, 1.0, 1.4, WX - 7, y + WALL_H + 0.8, WZ - 4);
    this.box(roofParts, 2.2, 3.2, 0.15, WX + 3.5, y + 1.6, WZ + HD + 0.28);
    for (const [p, mat] of [[walls, mats.std({ color: 0x8d4f3f, roughness: 0.9 })], [roofParts, mats.std({ color: 0x6b6f75, roughness: 0.8, metalness: 0.25 })]] as const) {
      const geo = mergeGeometries(p, false); p.forEach((g) => g.dispose());
      if (!geo) continue; this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mat); mesh.receiveShadow = true; mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.group.add(mesh);
    }
    // skylights: glass wells with frames, glowing amber so they read at night
    const frames: THREE.BufferGeometry[] = [];
    for (const s of SKYLIGHTS) {
      this.box(frames, 3.0, 0.5, 2.2, s.x, y + WALL_H + 0.45, s.z);
      const gg = new THREE.BoxGeometry(2.4, 0.25, 1.6).toNonIndexed(); gg.translate(s.x, y + WALL_H + 0.78, s.z);
      this.geos.push(gg);
      const glass = new THREE.Mesh(gg, mats.std({ color: 0xffb020, roughness: 0.15, metalness: 0.2, emissive: 0xff8c00, emissiveIntensity: 0.9 }));
      glass.matrixAutoUpdate = false; glass.updateMatrix(); this.group.add(glass);
    }
    const fgeo = mergeGeometries(frames, false); frames.forEach((g) => g.dispose());
    if (fgeo) { this.geos.push(fgeo); const fm = new THREE.Mesh(fgeo, mats.std({ color: 0x3a3d42, roughness: 0.45, metalness: 0.7 })); fm.matrixAutoUpdate = false; fm.updateMatrix(); this.group.add(fm); }
    // climb ladder: two rails + rungs on the south face
    const lad: THREE.BufferGeometry[] = [];
    this.box(lad, 0.12, WALL_H, 0.12, CLIMB_X - 0.45, y + WALL_H / 2, WZ + HD + 0.35);
    this.box(lad, 0.12, WALL_H, 0.12, CLIMB_X + 0.45, y + WALL_H / 2, WZ + HD + 0.35);
    for (let i = 0; i < 6; i++) this.box(lad, 0.9, 0.1, 0.1, CLIMB_X, y + 0.9 + i * 1.1, WZ + HD + 0.35);
    const lgeo = mergeGeometries(lad, false); lad.forEach((g) => g.dispose());
    if (lgeo) { this.geos.push(lgeo); const lm = new THREE.Mesh(lgeo, mats.std({ color: 0xff8c1a, roughness: 0.5, metalness: 0.6 })); lm.matrixAutoUpdate = false; lm.updateMatrix(); this.group.add(lm); }
    // roof slab the player can stand on (top at WALL_H)
    try { this.roofCol = this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(HW, 0.5, HD).setTranslation(WX, y + WALL_H - 0.5, WZ)); } catch { this.roofCol = null; }
    this.buildBrewery();
  }

  /** Old brewery dressing merged onto the existing walls: cream corner stones, arched glowing windows, cornice, copper-green vent. No collider, no height change. */
  private buildBrewery() {
    const y = this.gy, parts: THREE.BufferGeometry[] = [];
    const cream = (x: number, yy: number, z: number) => this.box(parts, 0.7, 0.5, 0.7, x, yy, z);
    for (const sx of [-1, 1]) for (const sz of [-1, 1])
      for (let i = 0; i < 6; i++) cream(WX + sx * HW, y + 0.55 + i * 1.15, WZ + sz * HD);
    // cornice: cream strip just under the parapet on all four faces
    this.box(parts, HW * 2 + 0.8, 0.45, 0.3, WX, y + WALL_H - 0.55, WZ - HD - 0.05);
    this.box(parts, HW * 2 + 0.8, 0.45, 0.3, WX, y + WALL_H - 0.55, WZ + HD + 0.05);
    this.box(parts, 0.3, 0.45, HD * 2 + 0.8, WX - HW - 0.05, y + WALL_H - 0.55, WZ);
    this.box(parts, 0.3, 0.45, HD * 2 + 0.8, WX + HW + 0.05, y + WALL_H - 0.55, WZ);
    // arched windows on south + north faces: dark frame, glowing panes, mullions
    const pane: THREE.BufferGeometry[] = [];
    for (const sz of [-1, 1]) for (let i = 0; i < 5; i++) {
      const x = WX - 8 + i * 4, z = WZ + sz * (HD + 0.26);
      this.box(parts, 1.3, 2.6, 0.12, x, y + 4.0, z); // frame
      this.box(parts, 1.1, 2.3, 0.14, x, y + 4.0, z); // (dark, replaced below by panes offset outward)
      pane.push(new THREE.BoxGeometry(1.05, 2.25, 0.06).toNonIndexed().translate(x, y + 4.0, z + sz * 0.06));
      this.box(parts, 0.1, 2.25, 0.1, x, y + 4.0, z + sz * 0.08);
      this.box(parts, 1.1, 0.1, 0.1, x, y + 4.0, z + sz * 0.08);
      // arch cap: half-cylinder over the top
      const arch = new THREE.CylinderGeometry(0.65, 0.65, 0.12, 12, 1, false, 0, Math.PI).toNonIndexed();
      arch.rotateX(Math.PI / 2); arch.rotateY(Math.PI / 2); arch.translate(x, y + 5.3, z);
      this.geos.push(arch); parts.push(arch);
    }
    const cgeo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (cgeo) { this.geos.push(cgeo); const m = new THREE.Mesh(cgeo, mats.std({ color: 0xefe4cc, roughness: 0.85 })); m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    const pgeo = mergeGeometries(pane, false); pane.forEach((g) => g.dispose());
    if (pgeo) {
      this.geos.push(pgeo);
      const m = new THREE.Mesh(pgeo, mats.std({ color: 0xffd98a, roughness: 0.2, emissive: 0xffb020, emissiveIntensity: 1.1 }));
      m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m);
    }
    // copper-green roof vent (replaces the plain box vent look, same footprint)
    const vent: THREE.BufferGeometry[] = [];
    this.box(vent, 1.0, 1.1, 1.0, WX - 7, y + WALL_H + 0.55, WZ - 4);
    const cap = new THREE.ConeGeometry(0.85, 0.7, 10).toNonIndexed(); cap.translate(WX - 7, y + WALL_H + 1.45, WZ - 4); vent.push(cap);
    const vgeo = mergeGeometries(vent, false); vent.forEach((g) => g.dispose());
    if (vgeo) { this.geos.push(vgeo); const m = new THREE.Mesh(vgeo, mats.std({ color: 0x4e8a7a, roughness: 0.45, metalness: 0.6 })); m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
  }

  private buildDressing() {
    props.add(this.runGroup, 'gantry', { x: 460, y: this.ground(460, START_Z), z: START_Z, rotY: Math.PI / 2, text: 'ROOF HEIST', color: 0xff3b30 });
    props.add(this.runGroup, 'neon', { x: WX, y: this.gy + 5.4, z: WZ + HD + 0.45, text: 'ROOF', color: 0xff3b30 });
    props.add(this.runGroup, 'crates', { x: 455, y: this.ground(455, -343), z: -343, rotY: 0.4, color: 0xd8a24a });
    props.add(this.runGroup, 'crates', { x: 446, y: this.ground(446, -343.5), z: -343.5, rotY: -0.3, color: 0x8a5a3a });
    props.add(this.runGroup, 'barrels', { x: 464, y: this.ground(464, -345), z: -345, color: 0x2f8f5b });
    props.add(this.group, 'lamp', { x: 465, y: this.ground(465, -350), z: -350 });
    props.add(this.runGroup, 'floodlight', { x: 444, y: this.ground(444, -351), z: -351, rotY: 0.6 });
  }

  private buildGuards() {
    for (let i = 0; i < 4; i++) {
      const model = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      model.applyLook(randomLook('worker', i % 2 === 1, () => 0.3 + i * 0.17));
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      const coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
      this.myMats.push(coneMat);
      const geo = new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
      this.geos.push(geo);
      const cone = new THREE.Mesh(geo, coneMat); cone.renderOrder = 2; this.group.add(cone);
      this.group.add(model.object);
      this.guards.push({ model, cone, coneMat, s: i * 24, dir: i % 2 ? -1 : 1, phase: i * 1.7, x: WX, z: WZ, yaw: 0 });
    }
  }

  private buildRings() {
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.8, 1, 1.8) });
    _m.makeTranslation(CLIMB_X, this.gy + 0.08, CLIMB_Z); this.rings.setMatrixAt(0, _m);
    SKYLIGHTS.forEach((s, i) => { _m.makeTranslation(s.x, this.gy + WALL_H + 0.4, s.z); this.rings.setMatrixAt(i + 1, _m); });
    this.rings.count = 4;
  }

  private placePlayer(x: number, y: number, z: number) {
    this.game.player.position.set(x, y, z);
    try { this.game.player.body.setTranslation({ x, y: y + 0.9, z }, true); this.game.player.body.setLinvel({ x: 0, y: 0, z: 0 }, true); } catch { /* body gone */ }
    try { this.game.player.velocity?.set(0, 0, 0); } catch { /* ignore */ }
  }

  private start() {
    if (this.active) return;
    if (!this.open()) { this.game.hud.toast('ROOF HEIST', 'Open 20:00-02:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ROOF HEIST', 'Get out of the car first'); return; }
    this.active = true; this.runGroup.visible = true; this.phase = 'ground'; this.timeLeft = DURATION; this.got = 0; this.inCone = false;
    this.refreshRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'warehouse-roof-heist', text: 'Slip 3 skylights - climb only on a blind turn' });
    this.game.hud.toast('ROOF HEIST', `3 skylights, ${DURATION / 60} minutes - climb when no cone is on you`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 2, CZ) });
  }

  stop(ok = false) {
    if (!this.active) return;
    this.active = false; this.runGroup.visible = false; this.phase = 'ground'; this.setHud(''); this.refreshRings();
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'abandon', id: 'warehouse-roof-heist' });
  }

  private refreshRings() {
    const green = new THREE.Color(0x3cdc5a), amber = new THREE.Color(0xffd23f), dim = new THREE.Color(0x555555);
    this.rings.setColorAt(0, this.active && this.phase === 'ground' ? amber : dim);
    SKYLIGHTS.forEach((_, i) => this.rings.setColorAt(i + 1, !this.active ? dim : i < this.got ? green : amber));
    this.rings.visible = true;
  }

  private alarm() {
    this.game.wanted?.addHeat?.(10);
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('ALARM', 'Caught in a cone - 10 heat, 10 seconds gone');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_008.ogg', { volume: 0.5, position: new THREE.Vector3(CLIMB_X, this.gy + 2, CLIMB_Z) });
  }

  private stepCone(d: number) {
    this.coneAcc += d; if (this.coneAcc < 0.1) return; this.coneAcc = 0;   // 10 Hz, heist only
    const p = this.game.player.position;
    this.inCone = false;
    if (p.y > this.gy + WALL_H - 1.5) return;   // on the roof: cones sweep the ground only
    for (const g of this.guards) {
      const dx = p.x - g.x, dz = p.z - g.z, dist = Math.hypot(dx, dz);
      if (dist > VIEW) continue;
      const off = Math.atan2(dx, dz) - g.yaw;
      if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF) { this.inCone = true; return; }
    }
  }

  private beginClimb() {
    if (this.inCone) { this.alarm(); return; }   // caught on the wall: no climb, heat + lost time
    this.phase = 'climbing'; this.climbT = 0;
    this.game.hud.toast('CLIMBING', 'Stay out of the cones');
  }

  private finishClimb() {
    this.phase = 'roof';
    this.placePlayer(CLIMB_X, this.gy + WALL_H + 0.1, WZ + HD - 1.2);
    this.game.hud.toast('ON THE ROOF', 'Slip a skylight');
    this.refreshRings();
  }

  private slip() {
    this.got++;
    this.refreshRings();
    if (this.got >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'warehouse roof heist' });
      this.game.hud.toast('HEIST COMPLETE', `+${PAY.heist} dollars`);
      this.placePlayer(CLIMB_X, this.ground(CLIMB_X, CLIMB_Z) + 0.1, CLIMB_Z);
      this.stop(true); return;
    }
    this.game.hud.toast('SKYLIGHT OPEN', `${this.got} of ${NEED} - next one`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_003.ogg', { volume: 0.5, position: new THREE.Vector3(WX, this.gy + WALL_H + 1, WZ) });
  }

  private stepGuards(d: number) {
    // rectangle 9 m off the walls: perimeter length 2*(20+18)
    const hw = HW + 9, hd = HD + 9, per = 2 * (hw * 2 + hd * 2);
    for (const g of this.guards) {
      g.s = ((g.s + g.dir * 1.6 * d) % per + per) % per;
      let x = 0, z = 0, yaw = 0;
      if (g.s < hw * 2) { x = WX - hw + g.s; z = WZ - hd; yaw = Math.PI / 2; }
      else if (g.s < hw * 2 + hd * 2) { x = WX + hw; z = WZ - hd + (g.s - hw * 2); yaw = 0; }
      else if (g.s < hw * 4 + hd * 2) { x = WX + hw - (g.s - hw * 2 - hd * 2); z = WZ + hd; yaw = -Math.PI / 2; }
      else { x = WX - hw; z = WZ + hd - (g.s - hw * 4 - hd * 2); yaw = Math.PI; }
      if (g.dir < 0) yaw += Math.PI;
      g.x = x; g.z = z;
      g.yaw = yaw + Math.sin(this.game.time * 0.45 + g.phase) * 0.85;   // sweep: blind turns are the window
      g.model.object.position.set(x, this.gy, z);
      g.model.object.rotation.y = g.yaw;
      g.model.locomote(1.6); g.model.update(d);
      g.cone.position.set(x, this.gy + 0.08, z); g.cone.rotation.y = g.yaw;
      g.coneMat.opacity = 0.14 + 0.08 * (0.5 + 0.5 * Math.sin(this.game.time * 2 + g.phase));
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    this.stepGuards(d);
    const h = this.game.gfx.timeOfDay; this.prevH = h;
    if (!this.game.player || this.game.dead) { if (this.active) this.stop(false); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle;
    const nearPt = (x: number, z: number, r: number) => (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;

    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', `Only ${this.got} of ${NEED} skylights`); this.stop(false); return; }
      this.stepCone(d);
      if (this.phase === 'climbing') {
        this.climbT += d;
        if (this.inCone && this.climbT > 0.4) { this.alarm(); this.phase = 'ground'; this.placePlayer(CLIMB_X, this.gy + 0.1, CLIMB_Z); }
        else {
          const u = Math.min(1, this.climbT / CLIMB_T);
          this.placePlayer(CLIMB_X, this.gy + u * WALL_H, WZ + HD + 0.4);
          if (u >= 1) this.finishClimb();
        }
      } else if (this.phase === 'down') {
        this.climbT += d;
        const u = Math.min(1, this.climbT / CLIMB_T);
        this.placePlayer(CLIMB_X, this.gy + WALL_H + (1 - u) * 0.1 - u * WALL_H, WZ + HD + 0.4);
        if (u >= 1) { this.phase = 'ground'; this.placePlayer(CLIMB_X, this.gy + 0.1, CLIMB_Z); }
      }
      const mins = Math.ceil(this.timeLeft / 60);
      this.setHud(this.phase === 'roof' ? `SKYLIGHTS ${this.got}/${NEED} - ${mins} min` : this.inCone ? 'CONE ON YOU - DO NOT CLIMB' : `CLIMB WHEN BLIND - ${mins} min`);
      if (onFoot && this.phase === 'ground' && nearPt(CLIMB_X, CLIMB_Z, 3.5)) {
        (this.game as any).interact?.offer({ id: 'roof-heist-climb', x: CLIMB_X, y: this.gy + 1, z: CLIMB_Z, r: 4, priority: 4,
          label: this.inCone ? 'Climb - cone on you! Alarm!' : 'Climb the wall', act: () => this.beginClimb() });
      }
      if (onFoot && this.phase === 'roof') {
        const next = SKYLIGHTS[this.got];
        if (next && p.y > this.gy + WALL_H - 1.5 && nearPt(next.x, next.z, 3.2)) {
          (this.game as any).interact?.offer({ id: 'roof-heist-skylight', x: next.x, y: this.gy + WALL_H + 1, z: next.z, r: 4, priority: 4,
            label: `Slip skylight ${this.got + 1} of ${NEED}`, act: () => this.slip() });
        }
        if (nearPt(CLIMB_X, WZ + HD - 1.2, 3)) {
          (this.game as any).interact?.offer({ id: 'roof-heist-down', x: CLIMB_X, y: this.gy + WALL_H + 1, z: WZ + HD - 1.2, r: 3.5, priority: 3,
            label: 'Climb back down', act: () => { this.phase = 'down'; this.climbT = 0; } });
        }
      }
      this.blip.x = this.phase === 'roof' && SKYLIGHTS[this.got] ? SKYLIGHTS[this.got].x : CLIMB_X;
      this.blip.z = this.phase === 'roof' && SKYLIGHTS[this.got] ? SKYLIGHTS[this.got].z : CLIMB_Z;
      this.game.frameBlips.push(this.blip);
      return;
    }
    // idle: always-visible start point (even when closed, the neon/gantry show)
    if (onFoot && nearPt(START_X, START_Z, 5)) {
      (this.game as any).interact?.offer({ id: 'roof-heist-start', x: START_X, y: this.gy + 1, z: START_Z, r: 5, priority: 3,
        label: this.open() ? `Start the roof heist - ${PAY.heist} dollars` : `Roof heist - open 20:00-02:00`, act: () => this.start() });
    }
    if (this.open() && nearPt(START_X, START_Z, 9)) this.setHud('ROOF HEIST - climb the wall, not the door');
    else this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    if (this.roofCol) { try { this.game.world.removeCollider(this.roofCol, false); } catch { /* world gone */ } this.roofCol = null; }
    this.rings?.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const m of this.myMats) m.dispose();
    delete (this.game as any).warehouseRoofHeist;
  }
}
