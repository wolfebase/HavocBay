import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -42, CZ = -806, NEAR = 300;
const DURATION = 360, NEED = 4, CATCH_R = 10;
const SX = CX + 12; // 12 m off the ridge track, on the slope
// oval patrol loop around the anchor
const WAYPOINTS: { x: number; z: number }[] = [];
for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; WAYPOINTS.push({ x: CX + Math.cos(a) * 58, z: CZ + Math.sin(a) * 42 }); }

export class HeadlightDriftChase implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private beamMat: THREE.MeshBasicMaterial;
  private beams: THREE.Mesh[] = [];
  private startRing!: InstHandle;
  private catchRing!: InstHandle;
  private lampL!: InstHandle;
  private lampR!: InstHandle;
  private rings!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ffe98a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private elapsed = 0; private catches = 0;
  private rival: Vehicle | null = null;
  private wp = 0;
  private beamAcc = 0; private missCd = 0; private lostT = 0;
  private boostT = 0;
  private fog = 0.4;
  private gy = 9.3;

  constructor(private game: Game) {
    (game as any).headlightDriftChase = this;
    this.group.name = 'headlight-drift-chase';
    this.game.gfx.scene.add(this.group);
    this.gy = this.game.city?.heightAt?.(CX, CZ) ?? 9.3;
    this.beamMat = mats.uniqueBasic({ color: 0xffe98a, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
    this.buildStatic();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private ground(x: number, z: number) { return this.game.city?.heightAt?.(x, z) ?? this.gy; }

  private buildStatic() {
    const gy = this.ground(SX, CZ);
    props.add(this.group, 'gantry', { x: SX, y: gy, z: CZ, rotY: Math.PI / 2, text: 'LIGHTS', color: 0xffe98a });
    props.add(this.group, 'neon', { x: SX, y: gy + 4.2, z: CZ + 5.8, text: 'LIGHTS', color: 0xffe98a });
    props.add(this.group, 'cones', { x: SX - 4, y: this.ground(SX - 4, CZ + 8), z: CZ + 8, rotY: 0.3, color: 0xff6a1a });
    props.add(this.group, 'lamp', { x: SX + 5, y: this.ground(SX + 5, CZ - 6), z: CZ - 6 });
    props.add(this.group, 'crates', { x: CX - 6, y: this.ground(CX - 6, CZ + 9), z: CZ + 9, rotY: -0.4, color: 0x8a6a40 });
    this.startRing = inst.add('ring', { x: SX, y: gy + 0.08, z: CZ, scale: 3.5, color: 0xffe98a, owner: this.group });
    this.catchRing = inst.add('ring', { x: CX, y: this.gy + 0.1, z: CZ, scale: 5, color: 0xffe98a, owner: this.group, visible: false });
    this.lampL = inst.add('orb', { x: CX, y: 1, z: CZ, scale: 0.35, color: 0xfff2b0, owner: this.group, visible: false });
    this.lampR = inst.add('orb', { x: CX, y: 1, z: CZ, scale: 0.35, color: 0xfff2b0, owner: this.group, visible: false });
    this.rings = inst.batch('ring', WAYPOINTS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(4, 4, 4) });
    this.rings.count = WAYPOINTS.length;
    for (let i = 0; i < WAYPOINTS.length; i++) {
      const w = WAYPOINTS[i];
      this.rings.handles[i].set(w.x, this.ground(w.x, w.z) + 0.08, w.z, 4);
      this.rings.handles[i].setColor(i === 0 ? 0xffe98a : 0x8a94a0);
    }
    // two forward beam quads, laid flat and stretched ahead of the rival
    const geo = new THREE.PlaneGeometry(2.8, 22); geo.rotateX(-Math.PI / 2); geo.translate(0, 0, 11);
    this.geos.push(geo);
    for (let i = 0; i < 2; i++) {
      const m = new THREE.Mesh(geo, this.beamMat);
      m.castShadow = false; m.renderOrder = 5; m.visible = false;
      this.beams.push(m); this.group.add(m);
    }
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 21 || h < 2; }

  start() { this.startChase(true); }

  private startChase(force = false) {
    if (this.active) return;
    if (!force && !this.open()) { this.game.hud.toast('HEADLIGHT DRIFT', 'Chase hours 21:00-02:00'); return; }
    this.active = true; this.elapsed = 0; this.catches = 0; this.wp = 0; this.beamAcc = 0; this.missCd = 0; this.lostT = 0; this.boostT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'headlight-drift-chase', text: 'Catch 4 rivals by their beams' });
    this.game.hud.toast('HEADLIGHT DRIFT CHASE', `Catch ${NEED} rivals by their beams in ${DURATION / 60} minutes`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(SX, this.gy + 2, CZ) });
    this.spawnRival(0);
  }

  private spawnRival(atWp: number) {
    this.clearRival();
    const w = WAYPOINTS[atWp % WAYPOINTS.length];
    const next = WAYPOINTS[(atWp + 1) % WAYPOINTS.length];
    const yaw = Math.atan2(next.x - w.x, next.z - w.z);
    const y = this.ground(w.x, w.z) + 1.0;
    if (typeof this.game.spawnVehicle === 'function') {
      try {
        const v = this.game.spawnVehicle('sports', new THREE.Vector3(w.x, y, w.z), yaw, 0x223344);
        v.driver = 'ai'; v.headlightsOn = true; (v as any)._noSleep = true;
        this.rival = v;
      } catch { this.rival = null; }
    }
    if (!this.rival) { this.rival = null; } // fallback: beams alone mark the rival on the loop
    this.wp = (atWp + 1) % WAYPOINTS.length;
    this.beams.forEach((b) => { b.visible = true; });
    this.lampL.setVisible(true); this.lampR.setVisible(true); this.catchRing.setVisible(true);
  }

  private clearRival() {
    if (this.rival && !this.rival.destroyed && this.game.player?.vehicle !== this.rival) {
      try { this.game.removeVehicle(this.rival); } catch { /* already gone */ }
    }
    this.rival = null;
    this.beams.forEach((b) => { b.visible = false; });
    this.lampL.setVisible(false); this.lampR.setVisible(false); this.catchRing.setVisible(false);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.clearRival();
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'headlight-drift-chase' });
  }

  busy() { return this.active; }

  private angleDiff(a: number, b: number) { return Math.atan2(Math.sin(a - b), Math.cos(a - b)); }

  private driveRival(d: number) {
    if (!this.rival || this.rival.destroyed) return;
    const v = this.rival, p = v.position;
    const w = WAYPOINTS[this.wp];
    const dx = w.x - p.x, dz = w.z - p.z;
    if (dx * dx + dz * dz < 81) { this.wp = (this.wp + 1) % WAYPOINTS.length; return; }
    const want = Math.atan2(dx, dz);
    v.input.steer = Math.max(-1, Math.min(1, -this.angleDiff(want, v.yaw) * 1.6));
    v.input.throttle = this.boostT > 0 ? 1 : Math.abs(this.angleDiff(want, v.yaw)) > 0.6 ? 0.25 : 0.72;
    v.input.handbrake = false;
    this.boostT = Math.max(0, this.boostT - d);
  }

  // rival position/yaw: real car if spawned, else a ghost circling the loop on the beams alone
  private rivalPose(): { x: number; y: number; z: number; yaw: number } {
    if (this.rival && !this.rival.destroyed) { const p = this.rival.position; return { x: p.x, y: p.y, z: p.z, yaw: this.rival.yaw }; }
    const t = this.game.time * 0.09;
    const x = CX + Math.cos(t) * 58, z = CZ + Math.sin(t) * 42;
    return { x, y: this.ground(x, z) + 1, z, yaw: Math.atan2(-Math.sin(t) * 58, Math.cos(t) * 42) };
  }

  private updateBeams(pose: { x: number; y: number; z: number; yaw: number }, dist: number) {
    const visible = dist < 90; // beams fade out as fog thickens
    const op = visible ? Math.max(0.08, 0.45 - this.fog * 0.3 - Math.max(0, dist - 30) * 0.004) : 0;
    this.beamMat.opacity = op;
    const fx = Math.sin(pose.yaw), fz = Math.cos(pose.yaw);
    const rx = fz, rz = -fx; // right of forward
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? -1 : 1;
      const b = this.beams[i];
      b.visible = visible;
      b.position.set(pose.x + rx * side * 0.95, this.ground(pose.x, pose.z) + 0.35, pose.z + rz * side * 0.95);
      b.rotation.y = pose.yaw + side * 0.06;
    }
    const gy = this.ground(pose.x, pose.z);
    this.lampL.set(pose.x + rx * -0.95 + fx * 1.6, gy + 0.7, pose.z + rz * -0.95 + fz * 1.6, 0.35);
    this.lampR.set(pose.x + rx * 0.95 + fx * 1.6, gy + 0.7, pose.z + rz * 0.95 + fz * 1.6, 0.35);
    this.lampL.setVisible(visible); this.lampR.setVisible(visible);
    this.catchRing.set(pose.x, gy + 0.12, pose.z, 5);
    this.catchRing.setColor(dist < CATCH_R ? 0x3cdc5a : 0xffe98a);
    this.catchRing.setVisible(true);
    if (this.rival) this.rival.mesh.visible = dist < 14; // the body only: you chase the lights
  }

  private beamCheck(d: number) {
    this.beamAcc += d; if (this.beamAcc < 0.1) return; this.beamAcc = 0; // 10 Hz
    this.missCd = Math.max(0, this.missCd - 0.1);
    const pose = this.rivalPose();
    const p = this.game.player?.position; if (!p) return;
    const dx = p.x - pose.x, dz = p.z - pose.z;
    const dist = Math.hypot(dx, dz);
    const visRange = 55 - this.fog * 37; // thick fog: the beams drown
    if (dist > visRange && dist < 110) {
      this.lostT += 0.1;
      if (this.lostT >= 3) { this.lostT = 0; this.fogLoss(); }
      return;
    }
    this.lostT = 0;
    if (dist >= CATCH_R) return;
    const off = Math.abs(this.angleDiff(Math.atan2(dx, dz), pose.yaw));
    if (off < 0.75) { this.catchRival(true); }
    else if (off > 2.2) {
      if (this.fog >= 0.55) this.fogLoss(); else this.catchRival(false);
    } else if (this.missCd <= 0) {
      this.missCd = 4; this.boostT = 2;
      this.elapsed += 10;
      this.game.hud.toast('BEAM MISS', 'You cut across, not inside the arc - 10 seconds');
    }
  }

  private fogLoss() {
    this.elapsed += 10;
    this.game.hud.toast('LOST IN THE FOG', 'You chased the body, not the beams - 10 seconds');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, this.gy + 2, CZ) });
    this.spawnRival(this.wp);
  }

  private catchRival(insideArc: boolean) {
    this.catches++;
    this.game.hud.toast('RIVAL CAUGHT', insideArc ? `${this.catches}/${NEED} - cut inside the arc` : `${this.catches}/${NEED} - thin fog saved you`);
    if (this.catches >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'headlight drift chase' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'headlight-drift-chase' });
      this.game.hud.toast('CHASE COMPLETE', `+${PAY.big} dollars - every beam read`);
      this.active = false; this.clearRival(); this.setHud('');
      return;
    }
    this.spawnRival(this.wp);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    if (!this.active) {
      if (this.open()) this.game.frameBlips.push(this.blip);
      const p = this.game.player?.position;
      if (p && !this.game.dead && (p.x - SX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({ id: 'headlight-drift-start', x: SX, y: this.gy + 1, z: CZ, r: 6, priority: 3, vehicleOk: true, label: `Start headlight chase - ${PAY.big} dollars`, act: () => this.startChase() });
      }
      return;
    }
    this.elapsed += d;
    const left = Math.max(0, DURATION - this.elapsed);
    if (left <= 0) {
      this.game.hud.toast('TIME UP', `Only ${this.catches}/${NEED} rivals caught`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'headlight-drift-chase' });
      this.stop(); return;
    }
    // fog breathes through the chase and leans on real weather fog when present
    const wxFog = (this.game as any).gfx?.wx?.fog ?? (this.game as any).weather?.cur?.fog ?? 0;
    this.fog = Math.min(1, Math.max(0, 0.35 + 0.35 * Math.sin(this.elapsed * 0.14) + Number(wxFog || 0) * 0.4));
    const pose = this.rivalPose();
    this.driveRival(d);
    const p = this.game.player?.position;
    const dist = p ? Math.hypot(p.x - pose.x, p.z - pose.z) : 999;
    this.updateBeams(pose, dist);
    for (let i = 0; i < WAYPOINTS.length; i++) this.rings.handles[i].setColor(i === this.wp ? 0xffe98a : 0x8a94a0);
    this.blip.x = pose.x; this.blip.z = pose.z;
    this.game.frameBlips.push(this.blip);
    this.beamCheck(d);
    const mm = Math.floor(left / 60), ss = Math.floor(left % 60);
    this.setHud(`HEADLIGHT CHASE ${this.catches}/${NEED} - ${mm}:${ss < 10 ? '0' : ''}${ss} - ${this.fog >= 0.55 ? 'THICK FOG - FOLLOW THE BEAMS' : 'FOLLOW THE BEAMS'}`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, catches: this.catches, need: NEED, remaining: this.active ? Math.max(0, DURATION - this.elapsed) : 0, fog: Math.round(this.fog * 100) / 100, hasRival: !!this.rival };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearRival();
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.beamMat.dispose();
    this.startRing.remove();
    this.catchRing.remove();
    this.lampL.remove(); this.lampR.remove();
    this.rings.dispose();
    this.hud?.remove();
    delete (this.game as any).headlightDriftChase;
  }
}
