import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = 153, CZ = 266;
const NEAR = 300;
const DUR = 240;
const SLICK_X = [117, 150, 183, 216];
const SX = 9, SZ = 4.5;

interface Slick { x: number; z: number; state: 'pending' | 'inside' | 'clean' | 'miss'; slid: boolean; ring: InstHandle; ice: THREE.Mesh; mat: THREE.MeshBasicMaterial }
interface Cop { v: Vehicle; ramCd: number }

const _fwd = new THREE.Vector3();
const _m = new THREE.Matrix4();

export class BlackIceChase implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private slicks: Slick[] = [];
  private cops: Cop[] = [];
  private cones: InstBatch | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#6ee7ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private timeLeft = 0;
  private acc = 0;
  private shownSec = -1;
  private disposed = false;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];

  constructor(private game: Game) {
    (game as any).blackIceChase = this;
    this.group.name = 'black-ice-chase';
    this.group.userData.noBatch = true;
    this.runGroup.name = 'black-ice-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  busy() { return this.active; }

  private build() {
    // Idle: one muted sign and street furniture only. Slicks, neon, floodlight,
    // barriers and cones live in runGroup and show only during a chase.
    props.add(this.group, 'sign', { x: CX + 22, z: CZ + 9, text: 'BLACK\nICE', color: 0x7f97a3 });
    props.add(this.group, 'lamp', { x: CX - 20, z: CZ + 10 });
    props.add(this.group, 'barrels', { x: CX - 24, z: CZ + 11, rotY: 0.4 });
    props.add(this.group, 'crates', { x: CX + 42, z: CZ + 11, rotY: -0.3 });
    props.add(this.runGroup, 'neon', { x: CX + 22, y: 4.2, z: CZ + 9, text: 'ICE', color: 0x6fa8b5 });
    props.add(this.runGroup, 'floodlight', { x: CX + 26, z: CZ - 10, rotY: Math.PI });
    props.add(this.runGroup, 'barrier', { x: CX - 14, z: CZ + 11.5, rotY: 0.08 });
    props.add(this.runGroup, 'barrier', { x: CX + 2, z: CZ + 11.5, rotY: -0.06 });
    props.add(this.runGroup, 'barrier', { x: CX + 34, z: CZ + 11.5, rotY: 0.05 });
    // Uneven-edged slick: border vertices pulled in by a deterministic amount.
    const iceGeo = new THREE.PlaneGeometry(2 * SX, 2 * SZ, 8, 4).rotateX(-Math.PI / 2);
    const pos = iceGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i), pz = pos.getZ(i);
      if (Math.abs(px) >= SX - 0.01 || Math.abs(pz) >= SZ - 0.01) {
        const pull = 0.35 + ((i * 37) % 10) * 0.09;
        if (Math.abs(px) >= SX - 0.01) pos.setX(i, Math.sign(px) * (Math.abs(px) - pull));
        if (Math.abs(pz) >= SZ - 0.01) pos.setZ(i, Math.sign(pz) * (Math.abs(pz) - pull * 0.7));
      }
    }
    pos.needsUpdate = true;
    for (const x of SLICK_X) {
      const mat = mats.uniqueBasic({ color: 0x9fb4bd, transparent: true, opacity: 0.22, depthWrite: false }) as THREE.MeshBasicMaterial;
      const ice = new THREE.Mesh(iceGeo, mat);
      ice.position.set(x, 0.06, CZ);
      ice.renderOrder = 2;
      this.runGroup.add(ice);
      this.myMats.push(mat);
      const ring = inst.add('ring', { x, y: 0.08, z: CZ, scale: 10, color: 0x9fb4bd, owner: this.runGroup });
      this.slicks.push({ x, z: CZ, state: 'pending', slid: false, ring, ice, mat });
    }
    this.myGeos.push(iceGeo);
    this.cones = inst.batch(prop('coneUnit'), 16, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35), color: 0xff6a1a });
    let i = 0;
    for (const x of SLICK_X) for (const dz of [-9, 9]) for (const dx of [-6, 6]) {
      if (i >= 16) break;
      _m.makeTranslation(x + dx, 0, CZ + dz);
      this.cones.setMatrixAt(i++, _m);
    }
    this.cones.setColorAt(0, new THREE.Color(0xff6a1a));
  }

  start() {
    if (this.active || this.disposed) return;
    const p = this.game.player.position;
    const pv = this.game.player.vehicle;
    let bx = p.x, bz = p.z, yaw = 0;
    if (pv) { _fwd.copy(pv.forward(_fwd)); bx = pv.position.x - _fwd.x * 26; bz = pv.position.z - _fwd.z * 26; yaw = pv.yaw; }
    else { bx = p.x - 26; bz = p.z; }
    this.active = true;
    this.runGroup.visible = true;
    this.timeLeft = DUR;
    this.acc = 0;
    this.shownSec = -1;
    for (const s of this.slicks) { s.state = 'pending'; s.slid = false; s.ring.setColor(0x9fb4bd); s.mat.opacity = 0.22; }
    this.cops.length = 0;
    try {
      if (typeof this.game.spawnVehicle === 'function') {
        for (let k = 0; k < 3; k++) {
          const v = this.game.spawnVehicle('police', new THREE.Vector3(bx + k * 8 - 8, 0.9, bz + (k - 1) * 4), yaw, 0x1a2a4a);
          v.driver = 'ai'; v.siren = true; v.input.handbrake = false;
          this.cops.push({ v, ramCd: 0 });
        }
      }
    } catch { /* cops are a bonus: the slicks still run */ }
    try { this.game.wanted?.addHeat?.(60); } catch { /* optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'black-ice-chase', text: 'Slide all 4 coolant slicks' });
    this.game.hud.toast('BLACK ICE CHASE', 'Brake early. Drift the slicks. Out-slide the cops');
    this.sound();
  }

  stop() { this.end(false, 'Chase called off'); }

  private sound() {
    try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  private onSlick(x: number, z: number) {
    for (const s of this.slicks) {
      const dx = (x - s.x) / SX, dz = (z - s.z) / SZ;
      if (dx * dx + dz * dz < 1) return s;
    }
    return null;
  }

  private slideCheck() {
    const pv = this.game.player.vehicle;
    const p = this.game.player.position;
    const pos = pv ? pv.position : p;
    const slip = pv?.slip ?? 0;
    const kmh = pv?.speedKmh ?? 0;
    for (const s of this.slicks) {
      if (s.state === 'clean' || s.state === 'miss') continue;
      const dx = (pos.x - s.x) / SX, dz = (pos.z - s.z) / SZ;
      const inside = dx * dx + dz * dz < 1;
      if (inside) {
        if (s.state === 'pending') s.state = 'inside';
        if (slip > 0.3 && kmh > 20 && kmh < 90) s.slid = true;
      } else if (s.state === 'inside') {
        if (s.slid) {
          s.state = 'clean';
          s.ring.setColor(0x3cdc5a);
          s.mat.opacity = 0.16;
          this.game.bus.emit('cash', { amount: PAY.job, reason: 'clean coolant slide' });
          try { this.game.wanted?.addHeat?.(-10); } catch { /* optional */ }
          this.game.hud.toast(`SLICK CLEAN`, `+${PAY.job} dollars - heat down`);
          this.sound();
        } else {
          s.state = 'miss';
          s.ring.setColor(0xff4444);
          s.mat.opacity = 0.16;
          this.game.hud.toast('SLICK MISSED', 'No slide - cops gain ground');
        }
        if (this.slicks.every((q) => q.state === 'clean' || q.state === 'miss')) this.finish();
      }
    }
  }

  private steerCop(c: Cop, dt: number) {
    const v = c.v;
    if (!v || v.destroyed) return;
    c.ramCd -= dt;
    const pv = this.game.player.vehicle;
    const target = pv ? pv.position : this.game.player.position;
    const dx = target.x - v.position.x, dz = target.z - v.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 4.5 && pv && c.ramCd <= 0) {
      c.ramCd = 6;
      this.timeLeft -= 10;
      try { this.game.wanted?.addHeat?.(10); } catch { /* optional */ }
      this.game.hud.toast('RAMMED!', '-10 s and +10 heat');
      v.input.throttle = -0.8; v.input.handbrake = true;
      return;
    }
    const onIce = this.onSlick(v.position.x, v.position.z) !== null;
    const fwd = v.forward(_fwd);
    const ang = Math.atan2(fwd.x * dz - fwd.z * dx, fwd.x * dx + fwd.z * dz);
    const vmax = onIce ? 12 : dist > 60 ? 28 : dist > 22 ? 23 : 15;
    let throttle = Math.abs(ang) > 2.2 && dist < 30 ? -0.7 : 1;
    v.input.steer = THREE.MathUtils.clamp((throttle < 0 ? -1 : 1) * ang * (onIce ? 1.6 : 2.2), -1, 1);
    if (v.speed > vmax && throttle > 0) throttle = -0.3;
    if (dist < 8) throttle = v.speed > 3 ? -0.5 : 0;
    v.input.throttle = throttle;
    v.input.handbrake = onIce && Math.abs(ang) > 1.1 && Math.abs(v.speed) > 10;
  }

  private clearCops() {
    for (const c of this.cops) {
      if (!c.v.destroyed && this.game.player.vehicle !== c.v) {
        try { c.v.input.throttle = 0; c.v.input.steer = 0; c.v.input.handbrake = true; this.game.removeVehicle(c.v); } catch { /* gone */ }
      }
    }
    this.cops.length = 0;
  }

  private finish() {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    const clean = this.slicks.filter((s) => s.state === 'clean').length;
    this.clearCops();
    this.setHud('');
    if (clean === 4) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'all four slicks clean' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'black-ice-chase' });
      this.game.hud.toast('ALL 4 CLEAN', `+${PAY.gig} dollars gig bonus - heat shaken off`);
      try { this.game.wanted?.addHeat?.(-50); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: clean >= 2 ? 'pass' : 'fail', id: 'black-ice-chase' });
      this.game.hud.toast('ICE CHASE DONE', `${clean}/4 slicks clean`);
    }
    this.sound();
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.clearCops();
    this.setHud('');
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'black-ice-chase' });
      this.game.hud.toast('ICE CHASE LOST', why);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !far || this.active;
    if (far && !this.active) { this.setHud(''); return; }
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 18 && hour < 23;
    if (!this.active) {
      const p = this.game.player.position;
      if (open && this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 324) {
        (this.game as any).interact?.offer({
          id: 'black-ice-chase', x: CX, y: 1, z: CZ, r: 18, priority: 3, vehicleOk: true,
          label: `Start Black Ice Chase - 4 slicks, ${PAY.job} dollars each`,
          act: () => this.start(),
        });
      } else this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'Out of time on the ice'); return; }
    const sec = Math.ceil(this.timeLeft);
    if (sec !== this.shownSec) {
      this.shownSec = sec;
      const clean = this.slicks.filter((s) => s.state === 'clean').length;
      this.setHud(`BLACK ICE ${clean}/4 slicks - ${sec}s left - brake early, drift the ice`);
    }
    const next = this.slicks.find((s) => s.state === 'pending' || s.state === 'inside');
    if (next) { this.blip.x = next.x; this.blip.z = next.z; this.game.frameBlips.push(this.blip); }
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.slideCheck(); }
    for (let i = this.cops.length - 1; i >= 0; i--) {
      const c = this.cops[i];
      if (c.v.destroyed) { this.cops.splice(i, 1); continue; }
      this.steerCop(c, dt);
    }
    if (this.game.dead) this.end(false, 'Wiped out on the ice');
  }

  debug() {
    return { active: this.active, visible: this.group.visible, clean: this.slicks.filter((s) => s.state === 'clean').length, cops: this.cops.length, timeLeft: Math.max(0, Math.round(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCops();
    this.game.gfx.scene.remove(this.group);
    for (const s of this.slicks) s.ring.remove();
    this.cones?.dispose();
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.hud?.remove();
    delete (this.game as any).blackIceChase;
  }
}
