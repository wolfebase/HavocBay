/**
 * S1684 - Mirage Chase: the car that vanishes when you look.
 * 16:00-20:00 at (369, 421) on the pavement beside the lane. One vehicleOk offer starts a 4-minute chase over a
 * 120 m lane on the real street z=410 (x 355..475). The rival shimmers and vanishes
 * while the camera stares at it, then reappears behind you: hunt its heat
 * shimmer and blind corners, not its taillights. 5 shimmer reads pay PAY.job
 * each; stealing the rival crate pays PAY.gig. Staring it out costs 10 s and
 * adds 10 heat. Perf: 2 cars, one shimmer batch (R3), one blip, mirage check
 * 1 Hz, camera > 300 m returns early.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 369, CZ = 421;
const NEAR = 300, START_R = 20, RUN_S = 240, HIDE_S = 10, STARE_DIST = 85;
const LANE_Z = 410, LANE_X0 = 355, LANE_X1 = 475;
const SHIMMERS = [
  { x: 365, z: LANE_Z - 3 }, { x: 395, z: LANE_Z + 3 }, { x: 425, z: LANE_Z - 3 },
  { x: 455, z: LANE_Z + 3 }, { x: 470, z: LANE_Z - 3 },
];
function nearStreetX(x: number): boolean {
  const r = ((x % 82) + 82) % 82;
  return Math.min(r, 82 - r) <= 14;
}
const _fwd = new THREE.Vector3(), _to = new THREE.Vector3(), _dummy = new THREE.Object3D(), _col = new THREE.Color();
const _q = new THREE.Quaternion(), _up = new THREE.Vector3(0, 1, 0);

export class MirageChase implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private startRing!: InstHandle;
  private beacon!: InstHandle;
  private ghost!: InstHandle;
  private crateMark!: InstHandle;
  private shimmers!: InstBatch;
  private fallback: THREE.Group | null = null;
  private fallbackGeos: THREE.BufferGeometry[] = [];
  private fallbackMats: THREE.Material[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#d8a0ff', size: 11 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private rival: Vehicle | null = null;
  private playerCar: Vehicle | null = null;
  private dir = 1;
  private fx = LANE_X0;
  private fz = LANE_Z;
  private hidden = false;
  private hiddenUntil = 0;
  private lastSeenX = LANE_X0;
  private lastSeenZ = LANE_Z;
  private readIdx = 0;
  private reads = 0;
  private timeLeft = 0;
  private acc = 0;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).mirageChase = this;
    this.group.name = 'mirage-chase';
    game.gfx.scene.add(this.group);
    this.buildDressing();
    this.startRing = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 3, color: 0xd8a0ff, owner: this.group });
    this.beacon = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.6, sy: 18, sz: 1.6, color: 0xd8a0ff, owner: this.group, visible: false });
    this.ghost = inst.add('ring', { x: LANE_X0, y: 0.1, z: LANE_Z, scale: 2.5, color: 0xff8ae0, owner: this.group, visible: false });
    this.crateMark = inst.add('box', { x: LANE_X0, y: 1.2, z: LANE_Z, sx: 1.3, sy: 1, sz: 1.3, color: 0xffd23f, owner: this.group, visible: false });
    this.shimmers = inst.batch('orb', SHIMMERS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.55, 0.55), color: 0xd8a0ff });
    this.refreshShimmers();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#e8c8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-chase'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'mirage-chase', name: 'MIRAGE', glyph: 'M', bg: '#7a2fb8',
        rows: () => [
          { t: 'Mirage Chase', s: this.active ? `Shimmer ${this.reads}/5 - ${Math.ceil(this.timeLeft)}s${this.hidden ? ' - MIRAGE HIDDEN' : ''}` : '16:00-20:00, stare it out, steal its crate', c: '#d8a0ff' },
          { t: 'Start a chase', s: this.active ? 'Chase live' : `5 shimmers pay ${PAY.job} each`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 16 && h < 20; }

  private buildDressing() {
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, rotY: Math.PI, text: 'MIRAGE', color: 0xd83aff });
    props.add(this.group, 'sign', { x: CX + 6, z: CZ + 1, rotY: Math.PI, text: 'MIRAGE\nCHASE', color: 0xb030ff });
    props.add(this.group, 'floodlight', { x: CX - 4, z: CZ + 1, rotY: 0.15, color: 0xd8a0ff });
    props.add(this.group, 'floodlight', { x: LANE_X0 + 4, z: LANE_Z - 11.5, rotY: 0.1, color: 0xd8a0ff });
    props.add(this.group, 'floodlight', { x: LANE_X1 - 4, z: LANE_Z + 11.5, rotY: Math.PI - 0.1, color: 0xd8a0ff });
    props.add(this.group, 'lamp', { x: CX + 4, z: CZ + 1 });
    props.add(this.group, 'crates', { x: CX - 6, z: CZ + 1, rotY: -0.3 });
    props.add(this.group, 'barrels', { x: LANE_X1 + 6, z: LANE_Z + 11.5, rotY: 0.2 });
    props.add(this.group, 'barrier', { x: CX - 8, z: CZ - 1, rotY: 0.05, color: 0xd83aff });
    for (let x = LANE_X0 + 8; x <= LANE_X1 - 4; x += 15) {
      if (!nearStreetX(x)) props.add(this.group, 'cones', { x, z: LANE_Z - 11.5, rotY: 0 });
      if (!nearStreetX(x + 7)) props.add(this.group, 'cones', { x: x + 7, z: LANE_Z + 11.5, rotY: Math.PI });
    }
  }

  private spawn(kind: string, x: number, z: number, yaw: number, color: number): Vehicle | null {
    const sv = (this.game as any).spawnVehicle;
    if (typeof sv !== 'function') return null;
    try { return sv.call(this.game, kind, new THREE.Vector3(x, 0.9, z), yaw, color) as Vehicle; } catch { return null; }
  }

  private buildFallback() {
    const g = new THREE.Group();
    const bodyGeo = new THREE.BoxGeometry(1.8, 0.65, 4.2), cabGeo = new THREE.BoxGeometry(1.6, 0.55, 2), wheelGeo = new THREE.CylinderGeometry(0.34, 0.34, 0.28, 12).rotateZ(Math.PI / 2);
    const bodyMat = mats.unique({ color: 0xb030ff, roughness: 0.35, metalness: 0.5, emissive: 0xb030ff, emissiveIntensity: 0.35 });
    const cabMat = mats.unique({ color: 0x11131a, roughness: 0.2, metalness: 0.6 });
    const tyreMat = mats.unique({ color: 0x101010, roughness: 0.9 });
    this.fallbackGeos.push(bodyGeo, cabGeo, wheelGeo); this.fallbackMats.push(bodyMat, cabMat, tyreMat);
    const body = new THREE.Mesh(bodyGeo, bodyMat); body.position.y = 0.55; body.castShadow = false;
    const cab = new THREE.Mesh(cabGeo, cabMat); cab.position.set(0, 1.12, -0.2); cab.castShadow = false;
    g.add(body, cab);
    for (const [wx, wz] of [[-0.85, 1.35], [0.85, 1.35], [-0.85, -1.35], [0.85, -1.35]]) {
      const w = new THREE.Mesh(wheelGeo, tyreMat); w.position.set(wx, 0.34, wz); w.castShadow = false; g.add(w);
    }
    g.visible = false; g.position.set(this.fx, 0, this.fz);
    this.group.add(g); this.fallback = g;
  }

  private start() {
    if (this.disposed || this.active || this.game.dead || !this.openHours()) {
      if (!this.openHours() && !this.active) this.game.hud.toast('MIRAGE CLOSED', 'Chases run 16:00-20:00');
      return;
    }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > START_R + 8) { this.game.hud.toast('MIRAGE CHASE', 'Go to the start ring at the MIRAGE sign first'); return; }
    if (!this.game.player.vehicle) {
      this.playerCar = this.spawn('sports' in VEHICLE_SPECS ? 'sports' : 'sedan', CX, CZ + 3, Math.PI, 0xd8a0ff);
      if (!this.playerCar) { this.game.hud.toast('MIRAGE CHASE', 'Get in a car first'); return; }
    }
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    this.rival = this.spawn(kind, LANE_X0, LANE_Z, Math.PI / 2, 0xb030ff);
    if (this.rival) { this.rival.driver = 'ai'; this.rival.input.handbrake = false; }
    else if (!this.fallback) this.buildFallback();
    this.active = true; this.dir = 1; this.hidden = false; this.hiddenUntil = 0;
    this.readIdx = 0; this.reads = 0; this.timeLeft = RUN_S; this.acc = 0;
    this.fx = LANE_X0; this.fz = LANE_Z;
    if (this.fallback) { this.fallback.visible = true; this.fallback.position.set(this.fx, 0, this.fz); }
    this.game.bus.emit('mission', { kind: 'start', id: 'mirage-chase', text: 'Chase the mirage - read 5 shimmers, steal its crate' });
    this.game.hud.toast('MIRAGE CHASE!', `5 shimmers pay ${PAY.job} each - staring it out costs 10 s`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private rivalPos(out: THREE.Vector3): THREE.Vector3 {
    if (this.rival && !this.rival.destroyed) return this.rival.position;
    return out.set(this.fx, 0, this.fz);
  }

  private steerRival(dt: number) {
    if (!this.active) return;
    const targetX = this.dir > 0 ? LANE_X1 : LANE_X0;
    const v = this.rival;
    if (v && !v.destroyed) {
      const dx = targetX - v.position.x, dz = LANE_Z - v.position.z;
      if (Math.hypot(dx, dz) < 6) this.dir *= -1;
      const f = v.forward(_fwd);
      const cross = f.z * dx - f.x * dz;
      v.input.steer = THREE.MathUtils.clamp(-cross * 0.12, -1, 1);
      v.input.throttle = Math.hypot(dx, dz) < 12 ? 0.45 : Math.abs(cross) > Math.hypot(dx, dz) * 0.85 ? 0.3 : 0.7;
      v.input.handbrake = false;
      return;
    }
    if (this.fallback) {
      const nx = this.fx + this.dir * 13 * dt;
      if (nx >= LANE_X1 || nx <= LANE_X0) { this.dir *= -1; this.fx = THREE.MathUtils.clamp(nx, LANE_X0, LANE_X1); }
      else this.fx = nx;
      this.fallback.position.set(this.fx, 0, LANE_Z);
      this.fallback.rotation.y = this.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
    }
  }

  private refreshShimmers() {
    for (let i = 0; i < SHIMMERS.length; i++) {
      const s = SHIMMERS[i];
      _dummy.position.set(s.x, 1.1, s.z); _dummy.rotation.set(0, 0, 0); _dummy.scale.setScalar(i < this.reads ? 0.55 : i === this.readIdx && this.active ? 1.1 : 0.55);
      _dummy.updateMatrix();
      this.shimmers.setMatrixAt(i, _dummy.matrix);
      this.shimmers.setColorAt(i, _col.setHex(i < this.reads ? 0x3cdc5a : i === this.readIdx && this.active ? 0xffffff : 0xd8a0ff));
    }
    this.shimmers.instanceMatrix.needsUpdate = true;
  }

  private vanish() {
    if (!this.active || this.hidden) return;
    this.hidden = true; this.hiddenUntil = this.game.time + HIDE_S;
    this.timeLeft = Math.max(0, this.timeLeft - HIDE_S);
    const pos = this.rivalPos(_to);
    this.lastSeenX = pos.x; this.lastSeenZ = pos.z;
    if (this.rival && !this.rival.destroyed) this.rival.mesh.visible = false;
    if (this.fallback) this.fallback.visible = false;
    this.crateMark.setVisible(false);
    this.ghost.set(this.lastSeenX, 0.1, this.lastSeenZ, 2.5);
    this.ghost.setVisible(true);
    try { this.game.wanted.addHeat(10); } catch { /* wanted not ready */ }
    this.game.hud.toast('MIRAGE LOST!', 'It vanished under your stare -10 s, +10 heat. Hunt the shimmer.');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45 }); } catch { /* optional */ }
  }

  private reappear() {
    const p = this.game.player.position;
    const pv = this.game.player.vehicle;
    const f = pv && !pv.destroyed ? pv.forward(_fwd) : _fwd.set(Math.sin(this.game.camYaw), 0, Math.cos(this.game.camYaw));
    let x = p.x - f.x * 26, z = p.z - f.z * 26;
    x = THREE.MathUtils.clamp(x, LANE_X0 + 2, LANE_X1 - 2);
    z = THREE.MathUtils.clamp(z, LANE_Z - 8, LANE_Z + 8);
    this.dir = x < (LANE_X0 + LANE_X1) / 2 ? 1 : -1;
    if (this.rival && !this.rival.destroyed) {
      const yaw = this.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
      try {
        this.rival.body.wakeUp();
        this.rival.body.setTranslation({ x, y: 0.9, z }, true);
        this.rival.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
        this.rival.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        this.rival.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      } catch { /* stale body - it drives back onto the lane */ }
      this.rival.mesh.visible = true;
    }
    if (this.fallback) { this.fx = x; this.fz = z; this.fallback.visible = true; this.fallback.position.set(x, 0, z); }
    this.hidden = false;
    this.ghost.setVisible(false);
    this.game.hud.toast('MIRAGE BEHIND YOU!', 'It slipped round - check your blind corner');
  }

  private stealCrate() {
    if (!this.active || this.hidden) return;
    this.wins++;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'mirage crate stolen' });
    try { this.game.wanted.addHeat(20); } catch { /* wanted not ready */ }
    this.game.hud.toast('CRATE STOLEN!', `+${PAY.gig} dollars - the mirage is gone`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'mirage-chase', text: `Crate stolen - +${PAY.gig} dollars` });
    this.end(true, 'Crate stolen');
  }

  stop() { this.end(false, 'Chase called off'); }

  private end(ok: boolean, why = '') {
    if (!this.active) return;
    this.active = false;
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) {
      try { this.rival.input.throttle = 0; this.rival.input.steer = 0; this.rival.input.handbrake = true; this.game.removeVehicle(this.rival); } catch { /* gone */ }
    }
    this.rival = null;
    if (this.playerCar && !this.playerCar.destroyed && this.game.player.vehicle !== this.playerCar) {
      try { this.game.removeVehicle(this.playerCar); } catch { /* gone */ }
    }
    this.playerCar = null;
    if (this.fallback) this.fallback.visible = false;
    this.ghost.setVisible(false); this.crateMark.setVisible(false);
    this.setHud('');
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'mirage-chase', text: why || `Chase over - ${this.reads}/5 shimmers` });
      this.game.hud.toast('CHASE OVER', why || `${this.reads}/5 shimmers read - jobs already banked`);
    }
    this.refreshShimmers();
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) { this.setHud(''); return; }
    const p = this.game.player.position;
    const hour = this.game.gfx.timeOfDay;

    if (!this.active) {
      this.startRing.set(CX, 0.08, CZ, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.startRing.setVisible(camNear);
      this.beacon.setTRS(CX, 0, CZ, 1.6, 18, 1.6);
      this.beacon.setVisible(camNear);
      this.beacon.setColor(this.openHours() ? '#d8a0ff' : '#888888');
      if (camNear) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.openHours() ? '#d8a0ff' : '#888888'; this.blip.size = 9; this.game.frameBlips.push(this.blip); }
      if (!this.game.dead && this.openHours() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < (START_R + 8) * (START_R + 8)) {
        (this.game as any).interact?.offer({
          id: 'mirage-chase-start', x: CX, y: 1, z: CZ, r: START_R + 8, priority: 4, vehicleOk: true,
          label: `Mirage Chase - 5 shimmers pay ${PAY.job} each, crate pays ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      if (camNear && Math.hypot(p.x - CX, p.z - CZ) < 40) {
        this.setHud(this.openHours() ? `MIRAGE CHASE - stare it out to lose it, hunt the shimmer - best wins ${this.wins}` : `MIRAGE CHASE - closed, chases 16:00-20:00 (now ${Math.floor(hour)}:00)`);
      } else this.setHud('');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, `Out of time - ${this.reads}/5 shimmers`); return; }
    if (this.game.dead) { this.end(false, 'You went down mid-chase'); return; }
    this.steerRival(dt);

    const rp = this.rivalPos(_to);
    if (!this.hidden) {
      this.crateMark.setTRS(rp.x, 1.2, rp.z, 1.3, 1, 1.3);
      this.crateMark.setVisible(true);
      if (Math.hypot(p.x - rp.x, p.z - rp.z) < 7) {
        (this.game as any).interact?.offer({
          id: 'mirage-chase-crate', x: rp.x, y: 1.2, z: rp.z, r: 7, priority: 9, vehicleOk: true,
          label: `Steal the mirage crate - ${PAY.gig} dollars`,
          act: () => this.stealCrate(),
        });
      }
    }

    // Shimmer read: player (car or on foot) over the next shimmer spot.
    const pv = this.game.player.vehicle;
    const px = pv && !pv.destroyed ? pv.position.x : p.x, pz = pv && !pv.destroyed ? pv.position.z : p.z;
    if (this.readIdx < SHIMMERS.length) {
      const s = SHIMMERS[this.readIdx];
      if ((px - s.x) ** 2 + (pz - s.z) ** 2 < 81) {
        this.readIdx++; this.reads++;
        this.game.bus.emit('cash', { amount: PAY.job, reason: `mirage shimmer ${this.reads}/5` });
        this.game.hud.toast(`SHIMMER ${this.reads}/5!`, `Heat read - +${PAY.job} dollars`);
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
        this.refreshShimmers();
        if (this.reads >= SHIMMERS.length) {
          this.game.bus.emit('mission', { kind: 'pass', id: 'mirage-chase', text: `All 5 shimmers read` });
          this.end(true, 'All 5 shimmers read'); return;
        }
      }
    }

    // 1 Hz: stare check - looking straight at the mirage drives it away.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.hidden) {
        if (this.game.time >= this.hiddenUntil) this.reappear();
      } else {
        const dx = rp.x - cam.x, dz = rp.z - cam.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 3 && dist < STARE_DIST) {
          this.game.gfx.camera.getWorldDirection(_fwd);
          if ((_fwd.x * dx + _fwd.y * 0 + _fwd.z * dz) / dist > 0.72) this.vanish();
        }
      }
    }
    this.blip.x = rp.x; this.blip.z = rp.z; this.blip.color = this.hidden ? '#ff8ae0' : '#d8a0ff'; this.blip.size = 11;
    this.game.frameBlips.push(this.blip);
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`MIRAGE ${this.hidden ? 'HIDDEN - hunt the shimmer' : 'IN SIGHT - do not stare'} - SHIMMER ${this.reads}/5 - ${mins}:${String(secs).padStart(2, '0')} LEFT`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, hidden: this.hidden, reads: this.reads, readIdx: this.readIdx,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), wins: this.wins, open: this.openHours(), x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) {
      try { this.game.removeVehicle(this.rival); } catch { /* gone */ }
    }
    this.rival = null;
    if (this.playerCar && !this.playerCar.destroyed && this.game.player.vehicle !== this.playerCar) {
      try { this.game.removeVehicle(this.playerCar); } catch { /* gone */ }
    }
    this.playerCar = null;
    try { this.shimmers.dispose(); this.startRing.remove(); this.beacon.remove(); this.ghost.remove(); this.crateMark.remove(); } catch { /* already gone */ }
    if (this.fallback) this.group.remove(this.fallback);
    for (const g of this.fallbackGeos) g.dispose();
    for (const m of this.fallbackMats) m.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).mirageChase;
  }
}
