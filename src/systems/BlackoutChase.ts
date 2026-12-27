/**
 * S1120 Blackout Chase - drive dark, bleed the heat.
 * 22:00-04:00, in your own car near (-40, 316) on the pavement of street z = 328: a 4-minute chase with heat
 * pre-loaded (+150). Four blipped checkpoints in order, each under 50 s,
 * paying PAY.petty (double in total darkness); finishing pays PAY.big.
 * Each checkpoint while wanted drops 0.5 star. A single patrol car shadows
 * you; 20 s in the dark re-spots it and costs 10 s off the leg clock.
 * Uses the real Blackout (game.blackout.debug().dim) when it is live, else
 * a 3-minute local lamp-dim from one mats.unique material.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = -40, CZ = 316;
const NEAR = 320;
const TOTAL_S = 240;
const LEG_S = 50;
const CP_RADIUS = 13;
const FALLBACK_DIM_S = 180;
const DARK_HOLD_S = 20;
const RESPOT_COST_S = 10;

interface BlackoutLike { debug?: () => { active?: boolean; dim?: number } | undefined }

export class BlackoutChase implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#b7f4ff', size: 11 };
  private lampMat: THREE.MeshStandardMaterial;
  private patrol: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private disposed = false;
  private cps: { x: number; z: number }[] = [];
  private idx = 0;
  private totalLeft = 0;
  private legLeft = 0;
  private darkT = 0;
  private fallbackT = 0;
  private respotCd = 0;
  private tmpF = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).blackoutChase = this;
    this.group.name = 'blackout-chase';
    game.gfx.scene.add(this.group);
    this.lampMat = mats.unique({ color: 0x1a1206, emissive: 0xffc36b, emissiveIntensity: 2.2, roughness: 0.6 });
    this.buildDressing();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.2, color: 0xb7f4ff, owner: this.group, visible: false });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#b7f4ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.hud.style.display = 'none';
      game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'busted'); });
  }

  private buildDressing(): void {
    const poles: THREE.BufferGeometry[] = [];
    const heads: THREE.BufferGeometry[] = [];
    const props: THREE.BufferGeometry[] = [];
    const poleGeo = new THREE.CylinderGeometry(0.09, 0.12, 5.2, 6);
    // Lamp line along the z = 328 pavement only (z 316, x -52..-12): nothing in the lanes or buildings.
    for (const x of [-52, -40, -28, -16, -12]) {
      poles.push(poleGeo.clone().translate(x, 2.6, CZ));
      heads.push(new THREE.SphereGeometry(0.34, 10, 8).translate(x, 5.35, CZ));
    }
    // Two low crates on the pavement, clear of the start ring.
    props.push(new THREE.BoxGeometry(2.2, 1.1, 1.1).toNonIndexed().translate(-48, 0.55, CZ));
    props.push(new THREE.BoxGeometry(2.2, 1.1, 1.1).toNonIndexed().translate(-32, 0.55, CZ));
    // start gate: two posts + a low barrier marking the launch point
    poles.push(poleGeo.clone().translate(CX - 4, 2.6, CZ - 3));
    poles.push(poleGeo.clone().translate(CX + 4, 2.6, CZ - 3));
    heads.push(new THREE.SphereGeometry(0.34, 10, 8).translate(CX - 4, 5.35, CZ - 3));
    heads.push(new THREE.SphereGeometry(0.34, 10, 8).translate(CX + 4, 5.35, CZ - 3));
    props.push(new THREE.BoxGeometry(9, 0.5, 0.5).toNonIndexed().translate(CX, 0.5, CZ - 3));
    const merge = (parts: THREE.BufferGeometry[]) => {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      return geo;
    };
    const pg = merge(poles);
    if (pg) { const m = new THREE.Mesh(pg, mats.std({ color: 0x3a3f46, roughness: 0.6, metalness: 0.7 })); m.castShadow = false; this.group.add(m); }
    const hg = merge(heads);
    if (hg) { const m = new THREE.Mesh(hg, this.lampMat); m.castShadow = false; m.userData.noBatch = true; this.group.add(m); }
    const kg = merge(props);
    if (kg) { const m = new THREE.Mesh(kg, mats.std({ color: 0x242b33, roughness: 0.85 })); m.castShadow = false; m.receiveShadow = true; this.group.add(m); }
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 22 || h < 4; }

  private blackoutInfo(): { active: boolean; dim: number } {
    try {
      const b = (this.game as any).blackout as BlackoutLike | undefined;
      const d = b?.debug?.();
      if (d) return { active: d.active === true, dim: typeof d.dim === 'number' ? d.dim : 0 };
    } catch { /* fall through to the local lamp-dim */ }
    return { active: false, dim: 0 };
  }

  private isDark(): boolean {
    const b = this.blackoutInfo();
    return (b.active && b.dim >= 0.5) || this.fallbackT > 0;
  }

  private wanted(): { level: number; addHeat(h: number): void } | undefined {
    return (this.game as any).wanted as { level: number; addHeat(h: number): void } | undefined;
  }

  private sound(vol: number): void {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: vol });
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private start(): void {
    if (this.active || this.game.dead) return;
    const car = this.game.player.vehicle;
    if (!car || car.destroyed) return;
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 110 * 110) return;
    this.cps = this.makeCheckpoints(p.x, p.z);
    this.idx = 0;
    this.totalLeft = TOTAL_S;
    this.legLeft = LEG_S;
    this.darkT = 0;
    this.respotCd = 0;
    this.active = true;
    this.fallbackT = this.blackoutInfo().active ? 0 : FALLBACK_DIM_S;
    try { this.wanted()?.addHeat(150); } catch { /* heat is a bonus, not a gate */ }
    this.spawnPatrol();
    this.syncRing();
    this.game.bus.emit('mission', { kind: 'start', id: 'blackout-chase', text: `Blackout chase - 4 checkpoints, ${TOTAL_S} seconds` });
    this.game.hud.toast('BLACKOUT CHASE', `Heat +150 - hit 4 checkpoints in the dark, finish +${PAY.big} dollars`);
    this.sound(0.5);
  }

  private makeCheckpoints(ex: number, ez: number): { x: number; z: number }[] {
    const out: { x: number; z: number }[] = [];
    const base = Math.atan2(ez - CZ, ex - CX);
    const defs: [number, number][] = [[95, 0.5], [120, -1.1], [105, 2.2], [80, 3.4]];
    for (const [dist, da] of defs) {
      out.push({
        x: THREE.MathUtils.clamp(CX + Math.cos(base + da) * dist, -420, 420),
        z: THREE.MathUtils.clamp(CZ + Math.sin(base + da) * dist, -420, 420),
      });
    }
    return out;
  }

  private spawnPatrol(): void {
    this.clearPatrol();
    const car = this.game.player.vehicle;
    if (!car) return;
    const behind = this.tmpF.set(0, 0, 1).applyQuaternion(car.quaternion).multiplyScalar(-26);
    const px = car.position.x + behind.x, pz = car.position.z + behind.z;
    try {
      const v = this.game.spawnVehicle('police', new THREE.Vector3(px, 0.9, pz), car.yaw, 0x1a2a4a);
      v.driver = 'ai';
      v.siren = true;
      v.input.handbrake = false;
      this.patrol = v;
    } catch { this.patrol = null; }
  }

  private clearPatrol(): void {
    if (this.patrol && !this.patrol.destroyed && this.game.player.vehicle !== this.patrol) {
      try { this.game.removeVehicle(this.patrol); } catch { /* already gone */ }
    }
    this.patrol = null;
  }

  private syncRing(): void {
    const cp = this.cps[this.idx];
    if (!cp || !this.active) { this.ring.setVisible(false); return; }
    this.ring.set(cp.x, 0.06, cp.z, 3.2);
    this.ring.setColor(0xb7f4ff);
    this.ring.setVisible(true);
    this.blip.x = cp.x; this.blip.z = cp.z;
  }

  private hitCheckpoint(): void {
    const cp = this.cps[this.idx];
    const dark = this.isDark();
    const pay = dark ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'blackout checkpoint' });
    const w = this.wanted();
    if (w && w.level > 0) {
      try { w.addHeat(-50); } catch { /* heat is optional */ }
      this.game.hud.toast(`CHECKPOINT ${this.idx + 1}/4`, `+${pay} dollars${dark ? ' (darkness double)' : ''} - heat down 0.5 star`);
    } else {
      this.game.hud.toast(`CHECKPOINT ${this.idx + 1}/4`, `+${pay} dollars${dark ? ' (darkness double)' : ''}`);
    }
    this.sound(0.55);
    this.idx++;
    this.legLeft = LEG_S;
    this.darkT = 0;
    if (this.idx >= this.cps.length) this.finish();
    else this.syncRing();
  }

  private finish(): void {
    this.active = false;
    this.clearPatrol();
    this.ring.setVisible(false);
    this.setHud('');
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'blackout chase complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'blackout-chase' });
    this.game.hud.toast('CHASE SURVIVED', `All 4 checkpoints - banked +${PAY.big} dollars`);
    this.sound(0.7);
  }

  private end(ok: boolean, why: string): void {
    if (!this.active) return;
    this.active = false;
    this.clearPatrol();
    this.ring.setVisible(false);
    this.setHud('');
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'blackout-chase' });
      this.game.hud.toast('CHASE LOST', why);
    }
  }

  private steerPatrol(dt: number): void {
    const v = this.patrol;
    if (!v || v.destroyed) { this.patrol = null; return; }
    const pv = this.game.player.vehicle;
    if (!pv) return;
    const pp = pv.position;
    const tx = pp.x - v.position.x, tz = pp.z - v.position.z;
    const dist = Math.hypot(tx, tz);
    const fwd = v.forward(this.tmpF);
    const ang = Math.atan2(fwd.x * tz - fwd.z * tx, fwd.x * tx + fwd.z * tz);
    const vmax = dist > 60 ? 30 : dist > 22 ? 24 : 15;
    let throttle = Math.abs(ang) > 2.2 && dist < 30 ? -0.7 : 1;
    if (throttle < 0) v.input.steer = THREE.MathUtils.clamp(-ang * 2.2, -1, 1);
    else v.input.steer = THREE.MathUtils.clamp(ang * 2.2, -1, 1);
    if (v.speed > vmax && throttle > 0) throttle = -0.3;
    if (dist < 8) throttle = v.speed > 3 ? -0.5 : 0;
    v.input.throttle = throttle;
    v.input.handbrake = false;
    void dt;
  }

  update(dt: number): void {
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (far && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const real = this.blackoutInfo();
    const dark = this.isDark();
    // local lamp-dim: only our own unique material ever changes
    const wantDim = this.active && (this.fallbackT > 0 || (real.active && real.dim >= 0.4));
    this.lampMat.emissiveIntensity = wantDim ? 0.06 : 2.2;
    if (this.active && this.fallbackT > 0) this.fallbackT -= dt;
    if (this.active) {
      if (this.respotCd > 0) this.respotCd -= dt;
      const car = this.game.player.vehicle;
      if (!car || car.destroyed || this.game.dead) { this.end(false, 'You left the car - the patrol rolled on'); return; }
      this.totalLeft -= dt;
      this.legLeft -= dt;
      if (this.totalLeft <= 0) { this.end(false, 'The 4 minutes ran out - lights came back on'); return; }
      if (this.legLeft <= 0) { this.end(false, `Checkpoint ${this.idx + 1} missed in ${LEG_S}s`); return; }
      const cp = this.cps[this.idx];
      if (cp) {
        const d = Math.hypot(car.position.x - cp.x, car.position.z - cp.z);
        if (d < CP_RADIUS) { this.hitCheckpoint(); return; }
        this.game.frameBlips.push(this.blip);
      }
      this.steerPatrol(dt);
      // 20 s in the dark re-spots the patrol and costs 10 s off the leg clock
      if (dark && this.patrol && !this.patrol.destroyed) {
        this.darkT += dt;
        if (this.darkT >= DARK_HOLD_S && this.respotCd <= 0) {
          this.darkT = 0;
          this.respotCd = 8;
          this.legLeft = Math.max(5, this.legLeft - RESPOT_COST_S);
          this.game.hud.toast('RE-SPOTTED', `The patrol found your headlights - ${RESPOT_COST_S}s off this checkpoint`);
          this.sound(0.4);
        }
      } else this.darkT = Math.max(0, this.darkT - dt * 2);
      const darkTxt = dark ? 'DARK' : 'LIT';
      this.setHud(`BLACKOUT CHASE ${this.idx + 1}/4 - ${darkTxt} - checkpoint ${Math.max(0, Math.ceil(this.legLeft))}s - chase ${Math.max(0, Math.ceil(this.totalLeft))}s - heat ${this.wanted()?.level ?? 0}`);
      return;
    }
    // idle: offer only while driving, in hours, near the anchor
    if (this.openHours() && this.game.player.vehicle && !this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 <= 110 * 110) {
        const interact = (this.game as any).interact;
        if (interact && typeof interact.offer === 'function') {
          interact.offer({
            id: 'blackout-chase-start', x: p.x, y: 1, z: p.z, r: 6, priority: 5, vehicleOk: true,
            label: `Blackout chase - 4 checkpoints in ${TOTAL_S}s, finish +${PAY.big} dollars`,
            act: () => this.start(),
          });
        }
        this.setHud('BLACKOUT CHASE - 22:00-04:00, drive dark, bleed the heat');
      } else this.setHud('');
    } else this.setHud(this.openHours() ? 'BLACKOUT CHASE - get in a car near -40, 316' : 'BLACKOUT CHASE - runs 22:00-04:00');
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, checkpoint: this.idx + 1,
      totalLeft: Math.max(0, Math.ceil(this.totalLeft)), legLeft: Math.max(0, Math.ceil(this.legLeft)),
      dark: this.isDark(), fallback: this.fallbackT > 0, patrol: !!this.patrol, wanted: this.wanted()?.level ?? 0,
    };
  }

  dispose(): void {
    this.disposed = true;
    if (this.active) { this.active = false; this.clearPatrol(); }
    else this.clearPatrol();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.ring?.remove();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).blackoutChase;
  }
}
