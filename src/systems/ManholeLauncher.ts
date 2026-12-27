import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 0, CZ = 123;
const ROAD_Z = 82;          // east-west road the lids sit on
const PAD_Z = 66;           // 16 m north of the road: landing zone
const KIOSK = { x: 12, z: 93 }; // on the pavement, 12 m east of the x = 0 street
const NEAR = 300;
const SESSION_T = 180;
const LID_X = [-30, -18, -6, 6, 18, 30];
const PAD_X = [-30, -18, -6, 6, 18];
const PAD_NAME = ['CRATE STACK', 'VAN ROOF', 'ROOF', 'CRATE STACK', 'VAN ROOF'];
const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

interface Tracked { v: Vehicle; lid: number; state: 'run' | 'air' | 'done'; t: number; }
interface LidState { x: number; open: boolean; t: number; car: Tracked | null; }

export class ManholeLauncher implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // lids, pads and crates: visible only while a session is on
  private disposed = false;
  private session = false;
  private left = 0;
  private hits = 0;
  private hitsPaid = false;
  private lids: LidState[] = [];
  private padsHit: boolean[] = [];
  private cars: Tracked[] = [];
  private lidDiscs: InstBatch | null = null;
  private lidRings: InstBatch | null = null;
  private crateBatch: InstBatch | null = null;
  private padRings: InstHandle[] = [];
  private kioskGlow: THREE.Mesh | null = null;
  private kioskMat: THREE.MeshStandardMaterial | null = null;
  private blip: Blip = { x: CX, z: PAD_Z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private shownLidState = '';

  constructor(private game: Game) {
    (game as any).manholeLauncher = this;
    this.group.name = 'manhole-launcher';
    this.group.userData.noBatch = true;
    this.runGroup.name = 'manhole-launcher-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    for (const x of LID_X) this.lids.push({ x, open: false, t: 0, car: null });
    this.padsHit = PAD_X.map(() => false);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stopSession('WIPED OUT'); });
  }

  start() { this.startSession(); }
  stop() { this.stopSession('SESSION OVER'); }
  busy() { return this.session || this.cars.some((c) => c.state === 'air' || c.state === 'run'); }

  private build() {
    // Kiosk: booth + roof + glowing sign (merged, one draw call for the body).
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      parts.push(g);
    };
    add(3.2, 2.4, 1.6, KIOSK.x, 1.2, KIOSK.z);
    add(3.8, 0.25, 2.1, KIOSK.x, 2.5, KIOSK.z);
    add(0.25, 2.4, 0.25, KIOSK.x - 1.5, 1.2, KIOSK.z - 0.7);
    add(0.25, 2.4, 0.25, KIOSK.x + 1.5, 1.2, KIOSK.z - 0.7);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x3a4a5a, roughness: 0.7, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    this.kioskMat = mats.unique({ color: 0x222222, emissive: 0xffb020, emissiveIntensity: 1.2 });
    this.kioskGlow = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.5, 0.1), this.kioskMat);
    this.kioskGlow.position.set(KIOSK.x, 2.1, KIOSK.z + 0.86);
    this.kioskGlow.castShadow = false;
    this.group.add(this.kioskGlow);
    // Pad crate stacks: 3 crates per pad through one batch.
    this.crateBatch = inst.batch('box', PAD_X.length * 3, { owner: this.runGroup, color: 0xb98a4e });
    for (let i = 0; i < PAD_X.length; i++) {
      for (let j = 0; j < 3; j++) {
        _m.compose(_p.set(PAD_X[i] - 1.1 + j * 1.1, 0.55, PAD_Z - 0.8 + (j === 1 ? 0.9 : 0)), _q.identity(), _s.set(1, 1.1, 1));
        this.crateBatch.setMatrixAt(i * 3 + j, _m);
        this.crateBatch.setColorAt(i * 3 + j, _c.setHex(j === 1 ? 0x8a5a34 : 0xb98a4e));
      }
    }
    // One lid batch (discs + rings), at most 6.
    this.lidDiscs = inst.batch('disc', LID_X.length, { owner: this.runGroup });
    this.lidRings = inst.batch('ring', LID_X.length, { owner: this.runGroup });
    this.refreshLids(0);
    for (const x of PAD_X) {
      const h = inst.add('ring', { x, y: 0.05, z: PAD_Z, scale: 3.4, color: 0xffd23f, owner: this.runGroup });
      this.padRings.push(h);
    }
  }

  private refreshLids(time: number) {
    if (!this.lidDiscs || !this.lidRings) return;
    for (let i = 0; i < this.lids.length; i++) {
      const lid = this.lids[i];
      _m.compose(_p.set(lid.x, 0.06, ROAD_Z), _q.identity(), _s.set(1.3, 1, 1.3));
      this.lidDiscs.setMatrixAt(i, _m);
      this.lidDiscs.setColorAt(i, _c.setHex(lid.open ? 0xff7a1e : 0x6a6f76));
      const pulse = lid.open ? 1.9 + Math.sin(time * 5 + i) * 0.25 : 1.6;
      _m.compose(_p.set(lid.x, 0.08, ROAD_Z), _q.identity(), _s.set(pulse, 1, pulse));
      this.lidRings.setMatrixAt(i, _m);
      this.lidRings.setColorAt(i, _c.setHex(lid.open ? 0xff9a2e : 0x9aa0a8));
    }
  }

  private inHours() {
    const h = this.game.gfx.timeOfDay;
    return h >= 10 && h < 20;
  }

  private startSession() {
    if (this.session || this.disposed) return;
    if (!this.inHours()) { this.game.hud.toast('LAUNCH YARD CLOSED', 'Open 10:00-20:00'); return; }
    this.session = true;
    this.runGroup.visible = true;
    this.left = SESSION_T;
    this.hits = 0;
    this.hitsPaid = false;
    this.padsHit = PAD_X.map(() => false);
    for (const h of this.padRings) h.setColor(0xffd23f);
    this.game.bus.emit('mission', { kind: 'start', id: 'manhole-launcher', text: 'Launch cars onto the 5 pads' });
    this.game.hud.toast('MANHOLE LAUNCHER', `5 pads - ${SESSION_T}s - all 5 pays ${PAY.gig} dollars`);
  }

  private stopSession(why: string) {
    if (!this.session) return;
    this.session = false;
    this.runGroup.visible = false;
    this.game.bus.emit('mission', { kind: this.hits >= 5 ? 'pass' : 'fail', id: 'manhole-launcher' });
    if (why) this.game.hud.toast('SESSION OVER', `${why} - ${this.hits}/5 pads`);
    this.setHud('');
  }

  private openLid(i: number) {
    const lid = this.lids[i];
    if (!lid || lid.open) return;
    lid.open = true;
    lid.t = 25;
    this.game.hud.toast('LID OPEN', i < PAD_X.length ? `Aim for the ${PAD_NAME[i]} pad` : 'Free launch - no pad');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _p.set(lid.x, 1, ROAD_Z) });
    if (!lid.car && this.cars.filter((c) => c.state !== 'done').length < 3) this.spawnLaunchCar(i);
    this.refreshLids(this.game.time);
  }

  private spawnLaunchCar(lidIdx: number) {
    const spawn = (this.game as any).spawnVehicle;
    if (typeof spawn !== 'function' || !('sedan' in VEHICLE_SPECS)) return;
    const lid = this.lids[lidIdx];
    const v = spawn.call(this.game, 'sedan', new THREE.Vector3(lid.x, 0.9, ROAD_Z + 16), Math.PI, 0xd8a020) as Vehicle | null;
    if (!v || v.destroyed) return;
    v.driver = 'ai';
    v.input.handbrake = false;
    const t: Tracked = { v, lid: lidIdx, state: 'run', t: 0 };
    lid.car = t;
    this.cars.push(t);
    if (this.cars.length > 3) this.cars.splice(0, this.cars.length - 3);
  }

  private launch(v: Vehicle, lid: LidState, fromPlayer: boolean) {
    if (!v.body.isValid()) return;
    const mass = v.spec.mass;
    const lv = v.body.linvel();
    // Deterministic arc: ~12.5 m/s up, ~13.5 m/s north -> lands ~16 m away on the pad.
    v.body.setLinvel({ x: lv.x * 0.3, y: 12.5, z: -Math.max(13.5, Math.abs(lv.z) + 3) }, true);
    v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    v.input.throttle = 0;
    if (!fromPlayer) {
      const t = this.cars.find((c) => c.v === v);
      if (t) { t.state = 'air'; t.t = 0; }
    }
    this.game.wanted.addHeat(8);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_heavy_001.ogg', { volume: 0.6, position: _p.set(lid.x, 1, ROAD_Z) });
  }

  fixedUpdate(dt: number) {
    if (this.disposed) return;
    // Drive scripted launch cars straight at their lid (spawned aligned, so no steering needed).
    for (const c of this.cars) {
      if (c.state !== 'run' || !c.v.body.isValid()) continue;
      c.v.input.throttle = 1;
      c.v.input.steer = 0;
      c.v.input.handbrake = false;
      if (c.t > 12) { c.state = 'done'; c.t = 6; c.v.input.throttle = 0; }
      c.t += dt;
    }
    // Open lids are ramps: any fast car crossing one pops.
    for (const lid of this.lids) {
      if (!lid.open) continue;
      const check = (v: Vehicle, fromPlayer: boolean) => {
        if (v.destroyed || !v.body.isValid() || Math.abs(v.speed) < 5) return;
        if (this.cars.some((c) => c.v === v && c.state === 'air')) return;
        const p = v.position;
        if (Math.abs(p.x - lid.x) < 2.2 && Math.abs(p.z - ROAD_Z) < 2.2 && p.y < 2 && v.body.linvel().y < 6) this.launch(v, lid, fromPlayer);
      };
      for (const c of this.cars) if (c.state === 'run') check(c.v, false);
      const pv = this.game.player.vehicle;
      if (pv) check(pv, true);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.runGroup.visible = this.session;
    const d = Math.min(dt, 0.05);
    // Lid timers + visuals.
    let changed = false;
    for (const lid of this.lids) {
      if (!lid.open) continue;
      lid.t -= d;
      if (lid.t <= 0) { lid.open = false; lid.car = null; changed = true; }
    }
    if (changed || this.lids.some((l) => l.open)) this.refreshLids(this.game.time);
    // Session clock.
    if (this.session) {
      this.left -= d;
      if (this.left <= 0) { this.left = 0; this.stopSession('TIME UP'); }
      this.setHud(`MANHOLE LAUNCHER ${this.hits}/5 - ${Math.ceil(this.left)}s left`);
    } else this.setHud('');
    // Landing checks for airborne scripted cars.
    for (let i = this.cars.length - 1; i >= 0; i--) {
      const c = this.cars[i];
      if (c.state === 'air') {
        c.t += d;
        const p = c.v.position;
        const vy = c.v.body.isValid() ? c.v.body.linvel().y : 0;
        let resolved = false;
        if (vy < 0.5 && p.y < 3.2) {
          for (let pi = 0; pi < PAD_X.length; pi++) {
            if (this.padsHit[pi]) continue;
            if (Math.abs(p.x - PAD_X[pi]) < 3.4 && Math.abs(p.z - PAD_Z) < 3.4) {
              this.padsHit[pi] = true;
              this.padRings[pi]?.setColor(0x3cdc5a);
              this.hits++;
              if (this.session) {
                this.game.bus.emit('cash', { amount: PAY.job, reason: 'manhole pad' });
                this.game.hud.toast('PAD HIT', `+${PAY.job} dollars - ${this.hits}/5`);
              }
              if (this.hits >= 5 && !this.hitsPaid && this.session) {
                this.hitsPaid = true;
                this.game.bus.emit('cash', { amount: PAY.gig, reason: 'manhole gig' });
                this.game.hud.toast('ALL 5 PADS', `+${PAY.gig} dollars gig bonus`);
              }
              resolved = true;
              break;
            }
          }
          if (!resolved && p.y < 1.4) {
            if (this.session) {
              this.left = Math.max(0, this.left - 10);
              this.game.hud.toast('FLAT LANDING', '10 seconds lost');
            }
            resolved = true;
          }
        }
        if (resolved || c.t > 6) { c.state = 'done'; c.t = 5; c.v.input.throttle = 0; }
      } else if (c.state === 'done') {
        c.t -= d;
        if (c.t <= 0) {
          if (!c.v.destroyed && this.game.player.vehicle !== c.v) this.game.removeVehicle(c.v);
          this.lids[c.lid].car = null;
          this.cars.splice(i, 1);
        }
      }
    }
    // Offers: kiosk starts a session, lids open (and aim) launches.
    const p = this.game.player.position;
    if (!this.game.dead && !this.game.player.vehicle && (p.x - KIOSK.x) ** 2 + (p.z - KIOSK.z) ** 2 < 25 && !this.session && this.inHours()) {
      (this.game as any).interact?.offer({
        id: 'manhole-launcher-start', x: KIOSK.x, y: 1, z: KIOSK.z, r: 5, priority: 3,
        label: `Start Manhole Launcher - all 5 pads pays ${PAY.gig} dollars`,
        act: () => this.startSession(),
      });
    }
    for (let i = 0; i < this.lids.length; i++) {
      const lid = this.lids[i];
      if (!this.session || lid.open) continue; // lids are shown and opened only inside a session
      if ((p.x - lid.x) ** 2 + (p.z - ROAD_Z) ** 2 < 20) {
        (this.game as any).interact?.offer({
          id: `manhole-launcher-lid-${i}`, x: lid.x, y: 1, z: ROAD_Z, r: 4.5, priority: 4, vehicleOk: true,
          label: i < PAD_X.length ? `Open lid - launch for ${PAD_NAME[i]}` : 'Open lid - free launch',
          act: () => this.openLid(i),
        });
      }
    }
    // One blip: next unhit pad, or the kiosk when idle.
    if (this.session) {
      const pi = this.padsHit.findIndex((h) => !h);
      if (pi >= 0) { this.blip.x = PAD_X[pi]; this.blip.z = PAD_Z; this.blip.color = '#ffd23f'; }
      else { this.blip.x = KIOSK.x; this.blip.z = KIOSK.z; this.blip.color = '#3cdc5a'; }
      this.game.frameBlips.push(this.blip);
    } else if (this.inHours()) {
      this.blip.x = KIOSK.x; this.blip.z = KIOSK.z; this.blip.color = '#ffd23f';
      this.game.frameBlips.push(this.blip);
    }
    const key = this.lids.map((l) => (l.open ? '1' : '0')).join('');
    if (key !== this.shownLidState) { this.shownLidState = key; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.session,
      visible: this.group.visible,
      session: this.session,
      left: Math.ceil(this.left),
      hits: this.hits,
      openLids: this.lids.filter((l) => l.open).length,
      cars: this.cars.length,
      busy: this.busy(),
    };
  }

  dispose() {
    this.disposed = true;
    this.session = false;
    for (const c of this.cars) if (!c.v.destroyed && this.game.player.vehicle !== c.v) this.game.removeVehicle(c.v);
    this.cars.length = 0;
    this.lidDiscs?.dispose();
    this.lidRings?.dispose();
    this.crateBatch?.dispose();
    for (const h of this.padRings) h.remove();
    this.padRings.length = 0;
    this.kioskGlow?.geometry.dispose();
    this.kioskMat?.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m !== this.kioskGlow) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).manholeLauncher;
  }
}
