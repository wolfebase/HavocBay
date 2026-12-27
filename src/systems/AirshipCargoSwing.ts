/**
 * S1217 Airship Cargo Swing - hook the crates, ride the sway.
 * At the Airship Hangar apron (770, 170), 08:00-20:00: board the cargo
 * gondola for a 4-minute hands-free loop and hold 1.5 s at each of 4
 * swinging cargo nets in order to hook its crate (PAY.petty each, double
 * when hooked under 40 s). A hook mid-sway costs 10 s and a ground-crew
 * ped spotting the gondola within 3 m costs 10 s. All 4 hooks pay PAY.big.
 * The hangar's own airship/gondola (src/world/AirshipHangar.ts) is left
 * alone; this builds its own merged cargo ship when it runs.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 770, CZ = 170;
const NEAR = 350;
const DURATION = 240;
const HOLD_S = 1.5;
const HOOK_R = 11;
const SPOT_R = 3;
const PENALTY = 10;
const FAST_S = 40;
const SWAY_PERIOD = 25;
const OPEN_H = 8, CLOSE_H = 20;
const COOLDOWN = 20;
const DOCK = { x: 762, z: 184 };
const LOOP = { x0: 752, x1: 788, z0: 158, z1: 182, y: 16, speed: 4.5 };

const NETS: readonly (readonly [number, number])[] = [
  [752, 158], [788, 158], [788, 182], [752, 182],
];
const CREW_WP: readonly (readonly [number, number])[] = [
  [756, 166], [784, 166], [784, 174], [756, 174],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class AirshipCargoSwing implements System {
  static anchor = { x: CX, z: CZ, r: 110 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private netMeshes: THREE.Mesh[] = [];
  private netCrates: InstBatch | null = null;
  private staticCrates: InstHandle[] = [];
  private _cm = new THREE.Matrix4();
  private _ct = new THREE.Matrix4();
  private _cs = new THREE.Matrix4();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb400', size: 10 };
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private netAge = 0;
  private runT = 0;
  private loopD = 0;
  private swayMid = false;
  private pollT = 0;
  private spotCd = 0;
  private cooldown = 0;
  private crew: CharacterModel | null = null;
  private crewWp = 0;
  private disposed = false;
  private _v = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).airshipCargoSwing = this;
    this.group.name = 'airship-cargo-swing';
    this.dyn.name = 'airship-cargo-swing-dyn';
    this.dyn.visible = false;
    this.buildStatic();
    this.buildNets();
    this.buildShip();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffb400, owner: this.dyn, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dyn.visible,
      hooked: this.idx,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(),
      swayMid: this.swayMid,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private merge(parts: THREE.BufferGeometry[], mat: THREE.Material) {
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    return mesh;
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(10, 0.3, 5), DOCK.x, 0.15, DOCK.z, 0x8a8f96)); // boarding dock
    parts.push(part(new THREE.BoxGeometry(0.3, 3, 0.3), DOCK.x - 4, 1.5, DOCK.z - 2, 0x4a3a28));
    parts.push(part(new THREE.BoxGeometry(0.3, 3, 0.3), DOCK.x + 4, 1.5, DOCK.z - 2, 0x4a3a28));
    parts.push(part(new THREE.BoxGeometry(9, 0.15, 0.15), DOCK.x, 3.1, DOCK.z - 2, 0xffb400));
    for (const [nx, nz] of NETS) { // winch posts under each net anchor
      parts.push(part(new THREE.CylinderGeometry(0.14, 0.18, 4, 7), nx - 2.2, 2, nz, 0x39434e));
      parts.push(part(new THREE.BoxGeometry(2.6, 0.3, 0.3), nx - 1.1, 4.1, nz, 0xffb400));
      // crate stack by the winch: real prop('crate'), foot on the ground (lower 1.6x1.1x1.6, upper 1.3x1.0x1.3 on top)
      this.staticCrates.push(
        inst.add(prop('crate'), { x: nx + 2.4, y: 0, z: nz + 1.6, sx: 1.6, sy: 1.1, sz: 1.6, owner: this.group }),
        inst.add(prop('crate'), { x: nx + 2.4, y: 1.1, z: nz + 1.6, sx: 1.3, sy: 1.0, sz: 1.3, owner: this.group }),
      );
    }
    for (const [px, pz] of [[746, 158], [794, 182]] as const) { // apron lamps
      parts.push(part(new THREE.CylinderGeometry(0.09, 0.11, 6, 7), px, 3, pz, 0x3a3f4a));
      parts.push(part(new THREE.BoxGeometry(1.2, 0.3, 0.5), px, 6.1, pz, 0xffe9b0));
    }
    parts.push(part(new THREE.BoxGeometry(1.2, 1.0, 1.2), 758, 0.5, 178, 0xc8372a));
    parts.push(part(new THREE.BoxGeometry(1.2, 1.0, 1.2), 782, 0.5, 178, 0x2456d6));
    const mesh = this.merge(parts, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
    if (mesh) this.group.add(mesh);
  }

  private buildShip() {
    const parts: THREE.BufferGeometry[] = [];
    const profile: [number, number][] = [
      [-12, 0.4], [-10, 2.0], [-6, 3.8], [-1, 4.4], [4, 4.4], [8, 3.8], [11.5, 1.8], [12.5, 0.4],
    ];
    const lathe = new THREE.LatheGeometry(profile.map(([z, r]) => new THREE.Vector2(r, z)), 18).rotateX(Math.PI / 2);
    lathe.scale(1, 0.85, 1);
    parts.push(tint(flat(lathe), 0xe8b23a));
    parts.push(tint(flat(new THREE.BoxGeometry(3.4, 2.1, 6.4).translate(0, -4.6, 2)), 0x2b3a4a)); // gondola
    parts.push(tint(flat(new THREE.BoxGeometry(3.0, 1.0, 0.4).translate(0, -4.4, 5.2)), 0x9fd8ff)); // windows
    parts.push(tint(flat(new THREE.BoxGeometry(3.6, 0.15, 6.6).translate(0, -3.5, 2)), 0xffb400)); // roof strip
    parts.push(tint(flat(new THREE.BoxGeometry(0.35, 4.6, 6.6).translate(0, 2.2, -10.5)), 0xc8372a)); // tail fin
    parts.push(tint(flat(new THREE.BoxGeometry(10.5, 0.35, 3.6).translate(0, 0.2, -11)), 0xc8372a));
    parts.push(tint(flat(new THREE.BoxGeometry(0.35, 3.6, 5.6).translate(0, -2.2, -10.5)), 0xc8372a));
    for (const sx of [-2.4, 2.4]) {
      parts.push(tint(flat(new THREE.CylinderGeometry(0.16, 0.16, 2.4, 6).translate(sx, -3.8, 0.5)), 0x39434e));
      parts.push(tint(flat(new THREE.CylinderGeometry(0.16, 0.16, 2.4, 6).translate(sx, -3.8, 3.5)), 0x39434e));
    }
    const mesh = this.merge(parts, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.15 }));
    if (!mesh) return;
    mesh.matrixAutoUpdate = true;
    mesh.frustumCulled = false;
    mesh.name = 'airship-cargo-swing-ship';
    this.dyn.add(mesh);
    (this as any)._ship = mesh;
  }

  private netGeometry() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.CylinderGeometry(0.05, 0.05, 3.2, 5), 0, -1.6, 0, 0x2b2b2b)); // rope
    parts.push(part(new THREE.BoxGeometry(1.9, 0.12, 1.9), 0, -3.3, 0, 0xffd23f)); // net rim top
    parts.push(part(new THREE.BoxGeometry(1.9, 0.12, 1.9), 0, -4.9, 0, 0xffd23f)); // net rim bottom
    for (const sx of [-0.9, 0.9]) parts.push(part(new THREE.BoxGeometry(0.12, 1.7, 0.12), sx, -4.1, -0.9, 0xffd23f));
    for (const sx of [-0.9, 0.9]) parts.push(part(new THREE.BoxGeometry(0.12, 1.7, 0.12), sx, -4.1, 0.9, 0xffd23f));
    for (const sz of [-0.9, 0.9]) parts.push(part(new THREE.BoxGeometry(1.7, 0.12, 0.12), -0.9, -4.1, sz, 0xffd23f));
    for (const sz of [-0.9, 0.9]) parts.push(part(new THREE.BoxGeometry(1.7, 0.12, 0.12), 0.9, -4.1, sz, 0xffd23f));
    // crate in the net: real prop('crate') via netCrates (foot at local y -4.7), synced in update()
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    return geo;
  }

  private buildNets() {
    for (const [x, z] of NETS) {
      const geo = this.netGeometry();
      if (!geo) continue;
      this.geos.push(geo);
      const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      m.position.set(x, LOOP.y + 1.5, z);
      m.castShadow = false; m.visible = false;
      this.dyn.add(m);
      this.netMeshes.push(m);
    }
    this.netCrates = inst.batch(prop('crate'), this.netMeshes.length, { owner: this.dyn });
    for (let i = 0; i < this.netMeshes.length; i++) this.netCrates.setMatrixAt(i, this._cm.makeScale(0.001, 0.001, 0.001));
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private loopPoint(d: number, out: { x: number; z: number }) {
    const w = LOOP.x1 - LOOP.x0, h = LOOP.z1 - LOOP.z0, per = 2 * (w + h);
    d = ((d % per) + per) % per;
    if (d < w) { out.x = LOOP.x0 + d; out.z = LOOP.z0; }
    else if (d < w + h) { out.x = LOOP.x1; out.z = LOOP.z0 + (d - w); }
    else if (d < 2 * w + h) { out.x = LOOP.x1 - (d - w - h); out.z = LOOP.z1; }
    else { out.x = LOOP.x0; out.z = LOOP.z1 - (d - 2 * w - h); }
  }

  private start() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('HANGAR CLOSED', `Cargo swings run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const hangarFlying = (() => { try { return (this.game as any).airshipHangar?.debug?.().flying === true; } catch { return false; } })();
    if (hangarFlying) { this.game.hud.toast('HANGAR FLIGHT RUNNING', 'Wait for the tour flight to land'); return; }
    const p = this.game.player;
    this.state = 'active';
    this.idx = 0; this.timeLeft = DURATION; this.netAge = 0; this.runT = 0;
    this.loopD = 0; this.spotCd = 0; this.pollT = 0;
    p.frozen = true;
    this.dyn.visible = true;
    this.netMeshes.forEach((m) => { m.visible = true; });
    this.markNet();
    this.spawnCrew();
    this.game.bus.emit('crime', { kind: 'airship-cargo-swing', heat: 30, position: p.position.clone() });
    this.game.wanted.addHeat(20);
    this.game.bus.emit('mission', { kind: 'start', id: 'airship-cargo-swing', text: 'Hook 4 swinging cargo nets from the gondola' });
    this.game.hud.toast('CARGO SWING', 'Ride the gondola - hold to hook each blipped net');
  }

  private markNet() {
    if (this.idx >= NETS.length) { this.ring.setVisible(false); return; }
    const [x, z] = NETS[this.idx];
    this.ring.set(x, 0.06, z, 3); this.ring.setVisible(true);
    this.blip.x = x; this.blip.z = z;
  }

  private spawnCrew() {
    if (this.crew) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.47));
      m.object.position.set(CREW_WP[0][0], 0, CREW_WP[0][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.dyn.add(m.object);
      this.crew = m;
    } catch { this.crew = null; }
  }

  private hook() {
    if (this.state !== 'active' || this.idx >= NETS.length) return;
    const fast = this.netAge < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    const mid = this.swayMid;
    const mesh = this.netMeshes[this.idx];
    if (mesh) { mesh.visible = false; }
    this.game.bus.emit('cash', { amount: pay, reason: 'airship cargo net' });
    this.game.bus.emit('crime', { kind: 'airship-cargo-swing', heat: 10, position: this.game.player.position.clone() });
    if (mid) {
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      this.game.hud.toast(`NET ${this.idx + 1}/4 HOOKED MID-SWAY`, `+${pay} dollars - -${PENALTY} seconds`);
    } else {
      this.game.hud.toast(`NET ${this.idx + 1}/4 HOOKED`, `+${pay} dollars${fast ? ' (under 40 s - double)' : ''}`);
    }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.idx++;
    if (this.idx >= NETS.length) this.finish(true);
    else { this.netAge = 0; this.markNet(); }
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    const p = this.game.player;
    p.frozen = false; p.velocity.set(0, 0, 0);
    try { p.teleport(new THREE.Vector3(DOCK.x, 0.2, DOCK.z)); } catch { /* gone */ }
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'airship cargo swing complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'airship-cargo-swing' });
      this.game.hud.toast('SWING COMPLETE', `All 4 nets - bonus +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'airship-cargo-swing' });
      this.game.hud.toast('SWING OVER', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    if (this.crew) { this.dyn.remove(this.crew.object); this.crew = null; }
    this.netMeshes.forEach((m) => { m.visible = false; });
    const ship = (this as any)._ship as THREE.Mesh | undefined;
    if (ship) ship.visible = false;
    this.dyn.visible = false;
    this.ring.setVisible(false);
  }

  private updateCrew(dt: number) {
    const g = this.crew;
    if (!g) return;
    const o = g.object;
    const [tx, tz] = CREW_WP[this.crewWp];
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.crewWp = (this.crewWp + 1) % CREW_WP.length; return; }
    o.position.x += (dx / dist) * 1.8 * dt;
    o.position.z += (dz / dist) * 1.8 * dt;
    o.rotation.y = Math.atan2(dx, dz);
    try { g.play('walk', 0); } catch { /* clip loading */ }
    if (this.spotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < SPOT_R) {
      this.spotCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      this.game.wanted.addHeat(15);
      this.game.hud.toast('GROUND CREW SPOTTED YOU', `-${PENALTY} seconds`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    if (this.state === 'active') {
      this.timeLeft -= dt; this.netAge += dt; this.runT += dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
      this.loopD += LOOP.speed * dt;
      const pt = { x: LOOP.x0, z: LOOP.z0 };
      this.loopPoint(this.loopD, pt);
      const bob = Math.sin(this.runT * 0.9) * 0.6;
      this._v.set(pt.x, LOOP.y + bob, pt.z);
      const player = this.game.player;
      player.teleport(this._v);
      player.facing = Math.atan2(Math.sin(this.loopD * 0.1), Math.cos(this.loopD * 0.1));
      const ship = (this as any)._ship as THREE.Mesh | undefined;
      if (ship) {
        ship.visible = true;
        ship.position.set(pt.x, LOOP.y + 4.6 + bob, pt.z);
        ship.rotation.set(Math.sin(this.loopD * 0.05) * 0.04, 0, Math.sin(this.loopD * 0.04) * 0.03);
      }
      // 1 Hz sway + spot bookkeeping: nets sway on a 25 s phase.
      this.pollT -= dt;
      if (this.pollT <= 0) {
        this.pollT = 1;
        this.swayMid = Math.abs(Math.sin((this.runT % SWAY_PERIOD) / SWAY_PERIOD * Math.PI * 2)) > 0.55;
        this.updateCrew(dt * 1);
        if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
      } else {
        this.updateCrew(dt);
      }
      for (let i = this.idx; i < this.netMeshes.length; i++) {
        const m = this.netMeshes[i];
        if (!m.visible) continue;
        const sway = Math.sin((this.runT % SWAY_PERIOD) / SWAY_PERIOD * Math.PI * 2 + i * 0.7);
        m.rotation.z = sway * 0.22;
        m.rotation.x = Math.cos((this.runT % SWAY_PERIOD) / SWAY_PERIOD * Math.PI * 2 + i * 0.7) * 0.16;
      }
      if (this.netCrates) for (let i = 0; i < this.netMeshes.length; i++) {
        const m = this.netMeshes[i];
        if (i < this.idx || !m.visible) { this.netCrates.setMatrixAt(i, this._cm.makeScale(0.001, 0.001, 0.001)); continue; }
        m.updateMatrix();
        this._ct.makeTranslation(0, -4.7, 0);
        this._ct.multiply(this._cs.makeScale(1.5, 1.2, 1.5));
        this.netCrates.setMatrixAt(i, this._cm.multiplyMatrices(m.matrix, this._ct));
      }
      const [nx, nz] = NETS[this.idx];
      this.blip.x = nx; this.blip.z = nz;
      this.game.frameBlips.push(this.blip);
      const secs = Math.ceil(this.timeLeft);
      this.setHud(`SWING ${this.idx + 1}/4 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - hold to hook ${this.swayMid ? '(MID-SWAY: hook costs 10 s)' : '(calm)'}`);
      const inter = (this.game as any).interact;
      if (inter && Math.hypot(p.x - nx, p.z - nz) < HOOK_R) {
        inter.offer({
          id: 'airship-cargo-swing-hook', x: nx, y: 1, z: nz, r: HOOK_R, priority: 9, hold: HOLD_S,
          label: `Hold to hook net ${this.idx + 1}/4 - ${this.netAge < FAST_S ? PAY.petty * 2 : PAY.petty} dollars${this.swayMid ? ' (mid-sway: -10 s)' : ''}`,
          act: () => this.hook(),
        });
      }
      return;
    }

    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    if (!this.hoursOpen()) {
      this.setHud(`CARGO SWINGS ${OPEN_H}:00-${CLOSE_H}:00`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - DOCK.x, p.z - DOCK.z) < 5) {
        inter.offer({
          id: 'airship-cargo-swing-closed', x: DOCK.x, y: 1, z: DOCK.z, r: 5, priority: 3,
          label: `Cargo swings ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.game.hud.toast('HANGAR CLOSED', `Cargo swings run ${OPEN_H}:00-${CLOSE_H}:00`),
        });
      }
      return;
    }
    this.setHud(this.cooldown > 0 ? `CARGO SWING - next gondola in ${Math.ceil(this.cooldown)}s` : `CARGO SWING - 4 nets, finish pays ${PAY.big} dollars`);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - DOCK.x, p.z - DOCK.z) < 5) {
      inter.offer({
        id: 'airship-cargo-swing-start', x: DOCK.x, y: 1, z: DOCK.z, r: 5, priority: 8,
        label: `Board the cargo gondola - 4 nets, ${PAY.big} dollars`,
        act: () => this.start(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    if (this.state === 'active') {
      this.state = 'idle';
      try { this.game.player.frozen = false; } catch { /* gone */ }
    }
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    this.netCrates?.dispose();
    this.netCrates = null;
    for (const h of this.staticCrates) h.remove();
    this.staticCrates.length = 0;
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).airshipCargoSwing;
  }
}
