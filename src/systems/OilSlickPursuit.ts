/**
 * S1979 - Oil Slick Pursuit: your slicks are the roadblocks.
 * The fun is dropping the hazard - each slick cuts a pursuing car's grip for
 * 6 s, but a slick behind you cuts yours too, so you lay slicks for the chase
 * and dodge your own. Drop 4 slicks, slow 3 patrols and clear 1 star in
 * 4 minutes pays PAY.big. A self-slick costs 10 s; a patrol within 5 m adds
 * 15 heat. 3 patrol cars, 1 slick batch, 1 blip, grip check 10 Hz only in a
 * car, camera > 300 m returns early. Hours 16:00-23:00.
 * Show spot: -410,2,205,18,-399,2,205.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -410, CZ = 205, PROP_X = -399; // prop 11 m off the road centre (x = -410)
const NEAR = 300, OPEN_H = 16, CLOSE_H = 23, DURATION = 240;
const MAX_SLICK = 8, SLICK_LIFE = 20, SLICK_R = 3.6, GRIP_S = 6, SELF_COST = 10;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _s = new THREE.Vector3();

interface Slick { x: number; z: number; age: number; hits: number }
interface FallbackCar { mesh: THREE.Group; x: number; z: number; yaw: number }

export class OilSlickPursuit implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private dyn = new THREE.Group();
  private startRing!: InstHandle;
  private slicks!: InstBatch;
  private blip: Blip = { x: PROP_X, z: CZ, color: '#ffcc33', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private dropped = 0;
  private slowed = 0;
  private slowedFlag = [false, false, false];
  private slickList: Slick[] = [];
  private patrols: (Vehicle | null)[] = [null, null, null];
  private fallbacks: (FallbackCar | null)[] = [null, null, null];
  private gripT = [0, 0, 0, 0]; // 0 = player, 1..3 = patrols
  private wrapped = new Map<Vehicle, (i: number, f: number) => void>();
  private gripIdx = new Map<Vehicle, number>();
  private gripAcc = 0;
  private dropCd = 0;
  private heatCd = 0;
  private starGoal = 1;
  private runs = 0;

  constructor(private game: Game) {
    (game as any).oilSlickPursuit = this;
    this.group.name = 'oil-slick-pursuit';
    this.runGroup.name = 'oil-slick-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.dyn.name = 'oil-slick-pursuit-dyn';
    this.build();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffcc33, owner: this.group });
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.dyn);
    this.slicks = inst.batch('shadow', MAX_SLICK, { owner: this.dyn, color: 0x0a1420 });
    this.slicks.count = 0;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.fail('Wiped out'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'slick', name: 'SLICK PURSUIT', glyph: 'S', bg: '#7c2d12',
        rows: () => [
          { t: 'Oil Slick Pursuit', s: this.active ? `${this.dropped}/4 slicks - ${this.slowed}/3 slowed - ${Math.ceil(Math.max(0, this.timeLeft))}s left` : `${OPEN_H}:00-${CLOSE_H}:00 - 4 slicks, 3 slowed, clear a star, +${PAY.big} dollars`, c: '#ffd98a' },
          { t: 'Start a pursuit', s: this.active ? 'Pursuit live' : `Drop slicks - finish +${PAY.big} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.active; }

  private build() {
    props.add(this.group, 'neon', { x: PROP_X, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'SLICK', color: 0xffcc33 });
    props.add(this.runGroup, 'stall', { x: PROP_X, z: CZ - 9, rotY: -Math.PI / 2, text: 'SLICK DEPOT', color: 0xff7722 });
    props.add(this.runGroup, 'lamp', { x: PROP_X - 1, z: CZ + 6 });
    props.add(this.runGroup, 'floodlight', { x: PROP_X, z: CZ + 12, rotY: -0.5 });
    props.add(this.runGroup, 'barrels', { x: PROP_X + 6, z: CZ + 5, rotY: -0.2, color: 0x7c2d12 });
    props.add(this.runGroup, 'crates', { x: PROP_X + 5, z: CZ - 8, rotY: 0.3 });
    // Oil drum cluster, merged into one mesh (R1).
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      const g = new THREE.CylinderGeometry(0.42, 0.42, 1.05, 10).toNonIndexed();
      g.translate(PROP_X + 3.5 + (i % 3) * 1.1, 0.53, CZ - 4 + Math.floor(i / 3) * 1.1);
      parts.push(g);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x2a2f36, roughness: 0.55, metalness: 0.5 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
  }

  private addHeat(h: number) {
    try { (this.game as any).wanted?.addHeat?.(h); } catch { /* wanted optional */ }
  }
  private wantedLevel(): number {
    const w = (this.game as any).wanted as { level?: number } | undefined;
    return typeof w?.level === 'number' ? w.level : 0;
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('SLICK PURSUIT CLOSED', `Pursuits ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.active = true;
    this.runGroup.visible = true; this.startRing.setVisible(false);
    this.timeLeft = DURATION; this.dropped = 0; this.slowed = 0;
    this.slowedFlag = [false, false, false];
    this.slickList.length = 0; this.gripT = [0, 0, 0, 0];
    this.gripAcc = 0; this.dropCd = 0; this.heatCd = 0;
    this.refreshSlicks();
    const p = this.game.player.position;
    if (this.wantedLevel() === 0) this.addHeat(100); // guarantee a star to clear
    this.starGoal = Math.max(1, this.wantedLevel());
    // 3 patrols trailing the player on the road, else kinematic fallback cars.
    for (let i = 0; i < 3; i++) {
      const kind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
      try {
        const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 0.9, p.z + 28 + i * 24), Math.PI, 0xffffff);
        v.driver = 'ai'; v.input.handbrake = false; v.input.throttle = 0.6; v.input.steer = 0;
        this.patrols[i] = v;
      } catch { this.patrols[i] = null; this.makeFallback(i); }
    }
    this.dyn.visible = true;
    this.game.hud.toast('SLICK PURSUIT', 'Drop slicks behind the patrols - dodge your own');
    this.game.bus.emit('mission', { kind: 'start', id: 'oil-slick-pursuit', text: 'Drop 4 slicks, slow 3 patrols, clear a star' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private makeFallback(i: number) {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.55, 4.2), mats.std({ color: 0xf2f2f2, roughness: 0.4, metalness: 0.3 }));
    body.position.y = 0.55;
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.5, 2.0), mats.std({ color: 0x14213d, roughness: 0.2, metalness: 0.5 }));
    cabin.position.set(0, 1.05, -0.3);
    const bar = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.14, 0.4), mats.basic({ color: i % 2 ? 0x2266ff : 0xff3344 }));
    bar.position.set(0, 1.36, -0.3);
    g.add(body, cabin, bar);
    const p = this.game.player.position;
    g.position.set(CX, 0, p.z + 28 + i * 24); g.rotation.y = Math.PI;
    this.dyn.add(g);
    this.fallbacks[i] = { mesh: g, x: CX, z: p.z + 28 + i * 24, yaw: Math.PI };
  }

  stop(quiet = false) {
    if (!this.active) { this.clearSlicks(); this.clearPatrols(); this.runGroup.visible = false; return; }
    this.active = false;
    this.runGroup.visible = false; this.startRing.setVisible(true);
    this.clearSlicks();
    this.clearPatrols();
    this.restoreAllGrip();
    this.setHud('');
    if (!quiet) this.game.bus.emit('mission', { kind: 'abandon', id: 'oil-slick-pursuit', text: 'Pursuit ended' });
  }

  private clearSlicks() { this.slickList.length = 0; if (this.slicks) this.slicks.count = 0; }
  private clearPatrols() {
    for (let i = 0; i < 3; i++) {
      const v = this.patrols[i];
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
      }
      this.patrols[i] = null;
      const f = this.fallbacks[i];
      if (f) { this.dyn.remove(f.mesh); f.mesh.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); }
      this.fallbacks[i] = null;
    }
  }

  private dropSlick() {
    if (!this.active || this.dropCd > 0) return;
    const v = this.game.player.vehicle;
    const p = v ? v.position : this.game.player.position;
    if (this.slickList.length >= MAX_SLICK) this.slickList.shift();
    this.slickList.push({ x: p.x, z: p.z, age: 0, hits: 0 });
    this.dropped++;
    this.dropCd = 0.6;
    this.refreshSlicks();
    this.game.hud.toast(`SLICK DOWN ${Math.min(this.dropped, 4)}/4`, 'Grip cut for 6 s - watch your own');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactPlate_light_000.ogg', { volume: 0.4, position: new THREE.Vector3(p.x, 1, p.z) });
  }

  private refreshSlicks() {
    if (!this.slicks) return;
    this.slicks.count = this.slickList.length;
    for (let i = 0; i < this.slickList.length; i++) {
      const s = this.slickList[i];
      _m.makeTranslation(s.x, 0.05, s.z);
      _m.scale(_s.set(3.4, 1, 3.4));
      this.slicks.setMatrixAt(i, _m);
      this.slicks.setColorAt(i, _c.set(0x0a1420));
    }
  }

  private ensureGrip(v: Vehicle, idx: number) {
    if (this.wrapped.has(v)) return;
    try {
      const ctrl: any = v.ctrl;
      const orig: (i: number, f: number) => void = ctrl.setWheelFrictionSlip.bind(ctrl);
      this.wrapped.set(v, orig);
      this.gripIdx.set(v, idx);
      ctrl.setWheelFrictionSlip = (i: number, f: number) => orig(i, f * (this.gripT[idx] > 0 ? 0.35 : 1));
    } catch { /* friction hook optional */ }
  }
  private restoreGrip(v: Vehicle) {
    const orig = this.wrapped.get(v);
    if (!orig) return;
    try { (v.ctrl as any).setWheelFrictionSlip = orig; } catch { /* gone */ }
    this.wrapped.delete(v); this.gripIdx.delete(v);
  }
  private restoreAllGrip() { for (const v of [...this.wrapped.keys()]) this.restoreGrip(v); }

  private steerTo(v: Vehicle, tx: number, tz: number, throttle: number) {
    const off = Math.atan2(tx - v.position.x, tz - v.position.z) - v.yaw;
    v.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 1.6));
    v.input.throttle = throttle;
    v.input.handbrake = false;
  }

  private gripTick(step: number) {
    for (let i = 0; i < 4; i++) this.gripT[i] = Math.max(0, this.gripT[i] - step);
    // Age slicks, expire old ones.
    let dirty = false;
    for (let i = this.slickList.length - 1; i >= 0; i--) {
      this.slickList[i].age += step;
      if (this.slickList[i].age > SLICK_LIFE) { this.slickList.splice(i, 1); dirty = true; }
    }
    if (dirty) this.refreshSlicks();
    const p = this.game.player.position;
    const playerVeh = this.game.player.vehicle;
    if (playerVeh) this.ensureGrip(playerVeh, 0);
    for (let i = 0; i < 3; i++) if (this.patrols[i]) this.ensureGrip(this.patrols[i]!, i + 1);
    // Slick hits: bit 0 = player, bits 1..3 = patrols.
    for (const s of this.slickList) {
      if (playerVeh && !(s.hits & 1) && (playerVeh.position.x - s.x) ** 2 + (playerVeh.position.z - s.z) ** 2 < SLICK_R * SLICK_R) {
        s.hits |= 1; this.gripT[0] = GRIP_S;
        this.timeLeft = Math.max(0, this.timeLeft - SELF_COST);
        this.game.hud.toast('SELF-SLICK', `-${SELF_COST} seconds - dodge your own slicks`);
      }
      for (let i = 0; i < 3; i++) {
        const bit = 1 << (i + 1);
        if (s.hits & bit) continue;
        const v = this.patrols[i], f = this.fallbacks[i];
        const x = v ? v.position.x : f ? f.x : 0, z = v ? v.position.z : f ? f.z : 0;
        if ((x - s.x) ** 2 + (z - s.z) ** 2 < SLICK_R * SLICK_R) {
          s.hits |= bit; this.gripT[i + 1] = GRIP_S;
          if (!this.slowedFlag[i]) {
            this.slowedFlag[i] = true; this.slowed++;
            this.addHeat(-40);
            this.game.hud.toast(`PATROL SLOWED ${this.slowed}/3`, 'Grip cut for 6 s - heat down');
            (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(x, 1, z) });
          }
        }
      }
    }
    // A patrol on your bumper adds heat.
    this.heatCd = Math.max(0, this.heatCd - step);
    if (this.heatCd <= 0) {
      for (let i = 0; i < 3; i++) {
        const v = this.patrols[i], f = this.fallbacks[i];
        const x = v ? v.position.x : f ? f.x : 0, z = v ? v.position.z : f ? f.z : 0;
        if ((x - p.x) ** 2 + (z - p.z) ** 2 < 25) { this.heatCd = 4; this.addHeat(15); this.game.hud.toast('PATROL ON YOU', '+15 heat - keep moving'); break; }
      }
    }
    if (this.dropped >= 4 && this.slowed >= 3 && this.wantedLevel() < this.starGoal) this.finish();
  }

  private finish() {
    this.runs++;
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'oil slick pursuit' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'oil-slick-pursuit', text: `4 slicks, 3 patrols slowed, star cleared - +${PAY.big} dollars` });
    this.game.hud.toast('SLICK PURSUIT BANKED', `+${PAY.big} dollars - the road was yours`);
    this.stop(true);
  }
  private fail(reason: string) {
    if (!this.active) return;
    this.game.bus.emit('mission', { kind: 'fail', id: 'oil-slick-pursuit', text: reason });
    this.game.hud.toast('SLICK PURSUIT FAILED', reason);
    this.stop(true);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.runGroup.visible = near && this.active;
    this.dyn.visible = near && this.active;
    if (!near) return;
    const open = this.open();
    const p = this.game.player.position;
    const atProp = !this.game.dead && (p.x - PROP_X) ** 2 + (p.z - CZ) ** 2 < 256;
    if (!this.active) {
      this.startRing.setVisible(true);
      if (open && atProp) {
        (this.game as any).interact?.offer({
          id: 'oil-slick-pursuit-start', x: PROP_X, y: 1, z: CZ, r: 16, priority: 4, vehicleOk: true,
          label: `Oil Slick Pursuit - 4 slicks, slow 3 patrols, +${PAY.big} dollars`,
          act: () => this.start(),
        });
        this.setHud(`SLICK PURSUIT - drop slicks, finish +${PAY.big} dollars`);
      } else this.setHud('');
      this.game.frameBlips.push(this.blip);
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.timeLeft -= d;
    this.dropCd = Math.max(0, this.dropCd - d);
    if (this.timeLeft <= 0) { this.fail('Out of time'); return; }
    // Drop-slick offer follows the player (tap on phones, E on desktop).
    const veh = this.game.player.vehicle;
    if (veh && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'oil-slick-drop', x: p.x, y: 1, z: p.z, r: 8, priority: 5, vehicleOk: true,
        label: `Drop oil slick (${this.dropped}/4)`,
        act: () => this.dropSlick(),
      });
    }
    // Patrols chase hands-free.
    for (let i = 0; i < 3; i++) {
      const v = this.patrols[i];
      if (v && !v.destroyed) this.steerTo(v, p.x, p.z, this.gripT[i + 1] > 0 ? 0.35 : 0.85);
      const f = this.fallbacks[i];
      if (f) {
        const want = Math.atan2(p.x - f.x, p.z - f.z);
        let off = Math.atan2(Math.sin(want - f.yaw), Math.cos(want - f.yaw));
        f.yaw += Math.max(-1.6, Math.min(1.6, off * 2.2)) * d;
        const spd = this.gripT[i + 1] > 0 ? 4.5 : 12;
        f.x += Math.sin(f.yaw) * spd * d; f.z += Math.cos(f.yaw) * spd * d;
        f.mesh.position.set(f.x, 0, f.z); f.mesh.rotation.y = f.yaw;
      }
    }
    // 10 Hz grip / slick checks, only while the player is in a car.
    if (!veh) {
      this.setHud(`SLICK ${this.dropped}/4 - ${this.slowed}/3 slowed - get in a car, ${Math.ceil(this.timeLeft)}s left`);
      return;
    }
    this.gripAcc += d;
    if (this.gripAcc < 0.1) {
      this.setHud(`SLICK ${this.dropped}/4 - ${this.slowed}/3 slowed - ${Math.ceil(this.timeLeft)}s left${this.gripT[0] > 0 ? ' - IN YOUR OWN SLICK' : ''}`);
      return;
    }
    const step = this.gripAcc; this.gripAcc = 0;
    this.gripTick(step);
    if (!this.active) return;
    this.setHud(`SLICK ${this.dropped}/4 - ${this.slowed}/3 slowed - ${Math.ceil(this.timeLeft)}s left${this.gripT[0] > 0 ? ' - IN YOUR OWN SLICK' : ''}`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, dropped: this.dropped, slowed: this.slowed, timeLeft: Math.round(Math.max(0, this.timeLeft)), slicks: this.slickList.length, patrols: this.patrols.filter((v) => v).length, open: this.open(), starGoal: this.starGoal, runs: this.runs };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    this.startRing?.remove();
    if (this.slicks) this.slicks.dispose();
    this.hud?.remove();
    delete (this.game as any).oilSlickPursuit;
  }
}
