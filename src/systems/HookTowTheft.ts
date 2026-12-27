/**
 * S2422 - Hook Tow Theft: steal the tow truck, hook the cop.
 * The fun is a swinging hook on a cable: the hook only grabs a car when it
 * swings under it, so you drive in circles and time the drop, not a chase.
 * Flat fenced tow lot at (1020, -200), ground y 4.0, open 10:00-20:00.
 * Hold E to lower the pendulum hook, release to drop it. A hook under a car
 * banks money and drags it for 6 s; cops add heat, civilians pay double.
 * 5-minute run for a PAY.petty entry. 4 hooked pays PAY.job; all 4 cops
 * hooked with no missed drop pays PAY.score.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 1020, CZ = -200;
const BASE = 4.0;
const NEAR = 300;
const OPEN_FROM = 10, OPEN_TO = 20;
const RUN_S = 300;
const DRAG_S = 6;
const GRAB_R = 2.7;
const LEN_MIN = 2.2, LEN_MAX = 8.6, DROP_LEN = 4.2;
const TOW_KIND = 'truck' in VEHICLE_SPECS ? 'truck' : 'van';
const _v = new THREE.Vector3();
const _side = new THREE.Vector3();
const _f = { x: 0, y: 0, z: 0 };
const _p = { x: 0, y: 0, z: 0 };

interface Target { v: Vehicle; cop: boolean; hooked: boolean; hx: number; hz: number; yaw: number; kind: string; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => {
  if (g.index) { const n = g.toNonIndexed(); g.dispose(); n.deleteAttribute('uv'); return n; }
  g.deleteAttribute('uv'); return g;
};
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class HookTowTheft implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private truck: Vehicle | null = null;
  private targets: Target[] = [];
  private hookedCount = 0;
  private copHooked = 0;
  private seen = false;
  private jobPaid = false;
  private scorePaid = false;
  private timeLeft = 0;
  private jamT = 0;
  private len = LEN_MIN;
  private ax = 0; private axV = 0; private bz = 0; private bzV = 0;
  private wasE = false;
  private dragging: Target | null = null;
  private dragT = 0;
  private hookX = CX; private hookY = BASE + 2; private hookZ = CZ;
  private hookMesh: THREE.Mesh | null = null;
  private cable: THREE.Line | null = null;
  private cableGeo: THREE.BufferGeometry | null = null;
  private cableMat: THREE.Material | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a3c', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).hookTowTheft = this;
    this.group.name = 'hook-tow-theft';
    this.buildLot();
    props.add(this.group, 'gantry', { x: CX, y: BASE, z: CZ - 15, rotY: 0, text: 'HOOK TOW', color: 0xff5a3c });
    props.add(this.group, 'crates', { x: CX + 19, y: BASE, z: CZ - 12, rotY: 0.3, color: 0xd8a03c });
    props.add(this.group, 'barrels', { x: CX - 19, y: BASE, z: CZ + 11, rotY: -0.2, color: 0x2f7ad8 });
    props.add(this.group, 'lamp', { x: CX - 20, y: BASE, z: CZ - 13 });
    props.add(this.group, 'lamp', { x: CX + 20, y: BASE, z: CZ + 13 });
    props.add(this.group, 'floodlight', { x: CX + 18, y: BASE, z: CZ - 13, rotY: -0.6, color: 0xffd23f });
    this.buildHook();
    this.ring = inst.add('ring', { x: CX, y: BASE + 0.08, z: CZ - 15, scale: 4, color: 0xff5a3c, owner: this.group });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.gfx.scene.add(this.group);
    this.spawnFleet();
  }

  private buildLot() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(46, 0.14, 32), CX, BASE + 0.07, CZ, 0, 0, 0, 0x7d7f82));
    parts.push(part(new THREE.BoxGeometry(46, 0.03, 0.7), CX, BASE + 0.15, CZ - 8, 0, 0, 0, 0xffd23f));
    parts.push(part(new THREE.BoxGeometry(46, 0.03, 0.7), CX, BASE + 0.15, CZ + 8, 0, 0, 0, 0xffd23f));
    parts.push(part(new THREE.CylinderGeometry(3.4, 3.4, 0.03, 24), CX, BASE + 0.15, CZ, 0, 0, 0, 0x5a5d60));
    const HW = 23, HD = 16;
    for (let x = -HW; x <= HW; x += 4.6) {
      parts.push(part(new THREE.BoxGeometry(0.22, 2.6, 0.22), CX + x, BASE + 1.3, CZ - HD, 0, 0, 0, 0x9aa0a6));
      parts.push(part(new THREE.BoxGeometry(0.22, 2.6, 0.22), CX + x, BASE + 1.3, CZ + HD, 0, 0, 0, 0x9aa0a6));
    }
    for (let z = -HD + 4.6; z < HD; z += 4.6) {
      parts.push(part(new THREE.BoxGeometry(0.22, 2.6, 0.22), CX - HW, BASE + 1.3, CZ + z, 0, 0, 0, 0x9aa0a6));
      parts.push(part(new THREE.BoxGeometry(0.22, 2.6, 0.22), CX + HW, BASE + 1.3, CZ + z, 0, 0, 0, 0x9aa0a6));
    }
    for (const e of [-1, 1]) {
      parts.push(part(new THREE.BoxGeometry(HW * 2, 0.14, 0.14), CX, BASE + 2.45, CZ + e * HD, 0, 0, 0, 0xff5a3c));
      parts.push(part(new THREE.BoxGeometry(HW * 2, 0.1, 0.1), CX, BASE + 1.25, CZ + e * HD, 0, 0, 0, 0x6b7076));
      parts.push(part(new THREE.BoxGeometry(0.14, 0.14, HD * 2), CX + e * HW, BASE + 2.45, CZ, 0, 0, 0, 0xff5a3c));
      parts.push(part(new THREE.BoxGeometry(0.1, 0.1, HD * 2), CX + e * HW, BASE + 1.25, CZ, 0, 0, 0, 0x6b7076));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildHook() {
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.CylinderGeometry(0.09, 0.09, 1.1, 8), 0, 0.55, 0, 0, 0, 0, 0x3a3f45),
      part(new THREE.TorusGeometry(0.42, 0.11, 8, 14, Math.PI * 1.5), 0, -0.25, 0, 0, 0, Math.PI / 4, 0xffd23f),
      part(new THREE.BoxGeometry(0.5, 0.14, 0.3), 0, 1.15, 0, 0, 0, 0, 0xff5a3c),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    this.hookMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.6 }));
    this.hookMesh.castShadow = false;
    this.group.add(this.hookMesh);
    this.cableGeo = new THREE.BufferGeometry();
    this.cableGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9 * 3), 3));
    this.cableMat = mats.uniqueBasic({ color: 0x222222 });
    this.cable = new THREE.Line(this.cableGeo, this.cableMat);
    this.cable.frustumCulled = false;
    this.group.add(this.cable);
  }

  private spawnFleet() {
    if (this.truck && !this.truck.destroyed) return;
    try {
      this.truck = this.game.spawnVehicle(TOW_KIND, new THREE.Vector3(CX - 13, BASE + 1, CZ + 5), Math.PI / 2, 0xff5a3c);
      this.truck.input.handbrake = true;
    } catch { this.truck = null; }
    const defs: [string, boolean, number, number, number, number][] = [
      ['police', true, CX + 6, CZ - 9, 0.4, 0],
      ['police', true, CX + 13, CZ - 9, -0.3, 0],
      ['police', true, CX + 6, CZ + 9, Math.PI - 0.4, 0],
      ['police', true, CX + 13, CZ + 9, Math.PI + 0.3, 0],
      ['sedan', false, CX - 4, CZ - 9, 0.2, 0xd97a12],
      ['suv', false, CX - 4, CZ + 9, Math.PI - 0.2, 0x2e8b57],
    ];
    for (const [kind, cop, x, z, yaw, color] of defs) {
      if (!(kind in VEHICLE_SPECS)) continue;
      try {
        const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, BASE + 1, z), yaw, color || undefined);
        v.input.handbrake = true;
        this.targets.push({ v, cop, hooked: false, hx: x, hz: z, yaw, kind });
      } catch { /* model missing: fewer targets, still playable */ }
    }
  }

  private resetFleet() {
    for (const t of this.targets) if (!t.v.destroyed && this.game.player.vehicle !== t.v) {
      try { this.game.removeVehicle(t.v); } catch { /* gone */ }
    }
    this.targets.length = 0;
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) {
      try { this.game.removeVehicle(this.truck); } catch { /* gone */ }
    }
    this.truck = null;
    this.spawnFleet();
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_FROM && h < OPEN_TO; }

  private start() {
    if (this.active || !this.open()) { if (!this.open()) this.game.hud.toast('TOW LOT CLOSED', 'Hook runs 10:00 to 20:00'); return; }
    if (!charge(this.game, PAY.petty, 'hook tow entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    if (!this.truck || this.truck.destroyed || !this.targets.length) this.resetFleet();
    this.active = true; this.timeLeft = RUN_S; this.hookedCount = 0; this.copHooked = 0;
    this.seen = false; this.jobPaid = false; this.scorePaid = false;
    this.jamT = 0; this.len = LEN_MIN; this.dragging = null; this.dragT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'hook-tow-theft', text: 'Hook 4 cars before time runs out' });
    this.game.hud.toast('HOOK TOW LIVE', `Steal the tow truck - 4 hooks pays ${PAY.job} dollars`);
    this.sound('confirmation_001.ogg');
  }

  private finish(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.dragging = null; this.len = LEN_MIN;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'hook-tow-theft', text: why });
    this.game.hud.toast(ok ? 'TOW RUN DONE' : 'TOW RUN OVER', why);
    this.resetFleet();
  }

  private stop() { this.finish(false, 'Run called off'); }

  private sound(name: string, vol = 0.5) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${name}`, { volume: vol, position: _v.set(CX, BASE + 1, CZ) }); } catch { /* no audio */ }
  }

  private anchorPoint(out: THREE.Vector3): THREE.Vector3 {
    const t = this.truck;
    if (!t || t.destroyed) return out.set(CX, BASE + 3.4, CZ);
    const f = t.forward(_v);
    return out.set(t.position.x - f.x * 3.1, t.position.y + 3.1, t.position.z - f.z * 3.1);
  }

  private drop() {
    if (!this.active || this.jamT > 0 || this.dragging) return;
    if (this.len < DROP_LEN) return;
    let best: Target | null = null; let bd = GRAB_R * GRAB_R;
    for (const t of this.targets) {
      if (t.hooked || t.v.destroyed) continue;
      const dx = t.v.position.x - this.hookX, dz = t.v.position.z - this.hookZ;
      const d2 = dx * dx + dz * dz;
      if (d2 < bd) { bd = d2; best = t; }
    }
    if (!best) {
      this.seen = true;
      const lost = takeUpTo(this.game, PAY.petty, 'missed hook drop');
      this.jamT = 5;
      this.game.hud.toast('MISSED DROP', lost > 0 ? `-${lost} dollars - hook jammed 5 s` : 'Hook jammed 5 s');
      this.sound('back_001.ogg');
      return;
    }
    best.hooked = true; this.hookedCount++;
    this.dragging = best; this.dragT = DRAG_S;
    const payAmt = best.cop ? PAY.petty : PAY.petty * 2;
    this.game.bus.emit('cash', { amount: payAmt, reason: best.cop ? 'cop car hooked' : 'civilian car hooked' });
    if (best.cop) {
      this.copHooked++;
      try { this.game.wanted.addHeat(30); } catch { /* wanted optional */ }
      this.game.hud.toast('COP HOOKED!', `+${payAmt} dollars - heat +30, drag it 6 s`);
    } else this.game.hud.toast('CAR HOOKED!', `+${payAmt} dollars double - drag it 6 s`);
    this.sound('bong_001.ogg', 0.7);
    if (!this.jobPaid && this.hookedCount >= 4) {
      this.jobPaid = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'four cars hooked' });
      this.game.hud.toast('FOUR HOOKED', `+${PAY.job} dollars`);
    }
    if (!this.scorePaid && this.copHooked >= 4 && !this.seen) {
      this.scorePaid = true;
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'all cop cars hooked unseen' });
      this.game.hud.toast('UNSEEN COP SWEEP', `+${PAY.score} dollars`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    if (this.jamT > 0) this.jamT -= d;
    if (this.active) this.timeLeft -= d;
    if (this.active && (this.timeLeft <= 0 || !this.open() || this.game.dead)) { this.finish(false, this.game.dead ? 'Run ended' : this.timeLeft <= 0 ? 'Time up' : 'The lot closed'); return; }

    const truck = this.truck && !this.truck.destroyed ? this.truck : null;
    const driving = !!truck && this.game.player.vehicle === truck;
    // pendulum: steering while moving pumps the swing, it settles when still
    if (truck && !this.dragging) {
      const steer = driving ? this.game.input.axis('KeyA', 'KeyD') : 0;
      this.axV += (-this.ax * 5.5 - this.axV * 1.1 + steer * Math.min(2.4, Math.abs(truck.speed) * 0.22)) * d;
      this.bzV += (-this.bz * 5.5 - this.bzV * 1.1 + steer * Math.min(1.2, Math.abs(truck.speed) * 0.1)) * d;
      this.ax += this.axV * d; this.bz += this.bzV * d;
      this.ax = Math.max(-0.7, Math.min(0.7, this.ax));
      this.bz = Math.max(-0.7, Math.min(0.7, this.bz));
    }
    // hold E lowers, release drops (phone prompt button feeds virtual KeyE)
    const eDown = driving && this.active && this.jamT <= 0 && !this.dragging && this.game.input.down('KeyE');
    if (eDown) this.len = Math.min(LEN_MAX, this.len + d * 3.4);
    else if (!this.dragging) this.len = Math.max(LEN_MIN, this.len - d * 4.5);
    if (this.wasE && !eDown && this.active && driving && this.jamT <= 0 && !this.dragging) this.drop();
    this.wasE = eDown;

    // hook position
    const a = this.anchorPoint(_v);
    if (this.dragging && !this.dragging.v.destroyed) {
      this.hookX = this.dragging.v.position.x; this.hookY = this.dragging.v.position.y + 1.2; this.hookZ = this.dragging.v.position.z;
    } else if (truck) {
      const f = truck.forward(_side); const sideX = -f.z, sideZ = f.x;
      const ox = sideX * Math.sin(this.ax) + f.x * Math.sin(this.bz);
      const oz = sideZ * Math.sin(this.ax) + f.z * Math.sin(this.bz);
      const horiz = Math.hypot(ox, oz);
      this.hookX = a.x + ox * this.len * 0.55;
      this.hookZ = a.z + oz * this.len * 0.55;
      this.hookY = Math.max(BASE + 0.6, a.y - Math.sqrt(Math.max(1, this.len * this.len - (horiz * this.len * 0.55) ** 2)));
    } else { this.hookX = CX; this.hookY = BASE + 2; this.hookZ = CZ; }
    if (this.hookMesh) { this.hookMesh.position.set(this.hookX, this.hookY, this.hookZ); this.hookMesh.rotation.y = truck ? truck.yaw : 0; }
    if (this.cable && this.cableGeo) {
      const show = !!truck && (this.active || this.len > LEN_MIN + 0.01);
      this.cable.visible = show;
      if (show) {
        const pos = this.cableGeo.getAttribute('position') as THREE.BufferAttribute;
        const sag = this.dragging ? 0.15 : 0.35;
        for (let i = 0; i <= 8; i++) {
          const t = i / 8;
          pos.setXYZ(i, a.x + (this.hookX - a.x) * t, a.y + (this.hookY - a.y) * t - sag * Math.sin(Math.PI * t) * (1 - t * 0.4), a.z + (this.hookZ - a.z) * t);
        }
        pos.needsUpdate = true;
      }
    }
    if (this.hookMesh) this.hookMesh.visible = !!truck;

    // offers
    const p = this.game.player.position;
    const nearGantry = (p.x - CX) ** 2 + (p.z - (CZ - 15)) ** 2 < 64;
    const inter = (this.game as any).interact;
    if (!this.disposed && !this.game.dead) {
      if (!this.active && this.open() && nearGantry && !this.game.player.vehicle) {
        inter?.offer({ id: 'hook-tow-start', x: CX, y: BASE + 1, z: CZ - 15, r: 7, priority: 3, label: `Steal the tow truck - ${PAY.petty} entry, 4 hooks pay ${PAY.job}`, act: () => this.start() });
      } else if (this.active && driving) {
        inter?.offer({ id: 'hook-tow-lower', x: truck!.position.x, y: truck!.position.y + 1, z: truck!.position.z, r: 6, priority: 5, vehicleOk: true, label: this.jamT > 0 ? 'Hook jammed...' : this.dragging ? 'Dragging - hold on' : 'Hold to lower hook - release to drop', act: () => { /* polled from input.down('KeyE') */ } });
      } else if (this.active && nearGantry) {
        inter?.offer({ id: 'hook-tow-stop', x: CX, y: BASE + 1, z: CZ - 15, r: 6, priority: 2, label: 'End the tow run', act: () => this.stop() });
      }
    }
    if (this.open() && !this.game.dead) this.game.frameBlips.push(this.blip);
    if (this.active) {
      const st = this.dragging ? 'DRAGGING - hold on' : this.jamT > 0 ? `JAMMED ${Math.ceil(this.jamT)}s` : driving ? 'Hold E to lower - release to drop' : 'Get in the tow truck';
      this.setHud(`HOOK ${this.hookedCount}/4 - ${Math.max(0, Math.ceil(this.timeLeft))}s - ${st}`);
    } else if (this.open() && nearGantry) this.setHud(`HOOK TOW - steal the tow truck, 4 hooks pay ${PAY.job} dollars`);
    else this.setHud('');
    if (!this.active && (!this.truck || this.truck.destroyed) && this.game.player.vehicle !== this.truck) this.spawnFleet();
  }

  fixedUpdate(dt: number) {
    if (this.disposed || !this.active || !this.dragging) return;
    const t = this.dragging, truck = this.truck;
    if (!truck || truck.destroyed || t.v.destroyed) { this.dragging = null; return; }
    this.dragT -= Math.min(dt, 0.05);
    const anchor = this.anchorPoint(_v);
    const tp = t.v.position;
    const dx = anchor.x - tp.x, dy = anchor.y - 1 - tp.y, dz = anchor.z - tp.z;
    const len = Math.hypot(dx, dy, dz);
    if (this.dragT <= 0 || len > 30) {
      this.game.hud.toast('RELEASED', len > 30 ? 'Cable too far - car let go' : 'Dragged and dropped');
      this.dragging = null; return;
    }
    if (len > 4.5) {
      try {
        t.v.body.wakeUp();
        const lv = t.v.body.linvel();
        const apart = ((lv.x - truck.body.linvel().x) * dx + (lv.z - truck.body.linvel().z) * dz) / Math.max(1, len);
        const j = Math.max(0, (len - 4.5) * 9000 + Math.max(0, apart) * 1400) * Math.min(dt, 0.05) / len;
        _f.x = dx * j; _f.y = 0; _f.z = dz * j;
        _p.x = tp.x; _p.y = tp.y; _p.z = tp.z;
        t.v.body.applyImpulse(_f, true);
        _f.x = -dx * j * 0.25; _f.z = -dz * j * 0.25;
        truck.body.applyImpulse(_f, true);
      } catch { /* body gone */ }
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, hooked: this.hookedCount, copHooked: this.copHooked, dragging: !!this.dragging, jammed: this.jamT > 0, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.open(), hook: { x: Math.round(this.hookX), y: +this.hookY.toFixed(1), z: Math.round(this.hookZ) } };
  }

  busy(): boolean { return this.active; }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.ring?.remove();
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) {
      try { this.game.removeVehicle(this.truck); } catch { /* gone */ }
    }
    this.truck = null;
    for (const t of this.targets) if (!t.v.destroyed && this.game.player.vehicle !== t.v) {
      try { this.game.removeVehicle(t.v); } catch { /* gone */ }
    }
    this.targets.length = 0;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    if (this.cableGeo) this.cableGeo.dispose();
    if (this.cableMat) this.cableMat.dispose();
    delete (this.game as any).hookTowTheft;
  }
}
