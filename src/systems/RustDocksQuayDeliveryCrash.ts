import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

// The fun is: the spill is the salvage - a crate only counts while it is still tumbling,
// so you scoop on the tumble and never after it settles.
// Quay strip x -645..-620 at -629, -300, ground y 0, flat. The tipped van, spill and driver
// stand on the quay only while a crash is live; the permanent neon, lamp, floodlight and
// low plinth stay. Rust, teal and sodium light. Auto-starts every 5 real minutes, 60-90 s.
const CX = -629, CZ = -300, NEAR = 300;
const N_CRATES = 6;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1.15, 1.15, 1.15);
const _c = new THREE.Color();

interface Crate {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  rx: number; rz: number; rvx: number; rvz: number;
  age: number; still: number; settled: boolean; scooped: boolean; dirty: boolean;
}

export class RustDocksQuayDeliveryCrash implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private disposed = false;
  private live = false;
  private remain = 0;
  private nextAuto = 0;
  private acc = 0; // 10 Hz settle / target check, live only
  private target = -1;
  private crates: Crate[] = [];
  private batch: InstBatch | null = null;
  private van: Vehicle | null = null;
  private driver: CharacterModel | null = null;
  private driverT = 0;
  private clean = 0;
  private scoopedCount = 0;
  private bonusPaid = false;
  private ring!: ReturnType<typeof inst.add>;
  private plinthGeo: THREE.BufferGeometry | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8c8', size: 9, job: true };

  constructor(private game: Game) {
    (game as any).rustDocksQuayDeliveryCrash = this;
    this.group.name = 'rust-docks-quay-delivery-crash';
    this.group.userData.hero = true;
    this.game.gfx.scene.add(this.group);
    this.liveGroup.name = 'rust-docks-quay-delivery-crash-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.nextAuto = this.game.time + 25;

    // Permanent dressing only: 3 PropKit props + one merged rust plinth (1 draw).
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 6.5, rotY: Math.PI, text: 'CRASH', color: 0x2fd8c8 });
    props.add(this.group, 'lamp', { x: -638, z: -306 });
    props.add(this.group, 'floodlight', { x: -621, z: -306, rotY: 0.6, color: 0xffb020 });
    this.buildPlinth();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 4, color: 0x2fd8c8, owner: this.group });

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.live) this.end(false); });
  }

  busy() { return this.live; }

  // One merged mesh: low rust plinth, tie-down posts and sodium trim along the quay edge.
  private buildPlinth() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (w: number, h: number, d: number, x: number, y: number, z: number, ry: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      _e.set(0, ry, 0); _q.setFromEuler(_e);
      g.applyMatrix4(_m.compose(_v.set(x, y, z), _q, _v.set(1, 1, 1)));
      const n = g.attributes.position.count;
      const col = new Float32Array(n * 3); _c.setHex(hex);
      for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      parts.push(g);
    };
    push(24, 0.35, 1.6, CX, 0.18, -306, 0, 0x6e3a22);
    push(24, 0.12, 0.25, CX, 0.42, -305.3, 0, 0xffb020);
    for (let i = 0; i < 5; i++) push(0.4, 1.1, 0.4, -643 + i * 4.5, 0.9, -306, 0.1 * i, 0x4a2c18);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.plinthGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.25 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  start() {
    if (this.live || this.disposed) return;
    this.cleanupLive();
    this.live = true;
    this.remain = 60 + Math.floor(Math.random() * 31); // 60-90 s
    this.clean = 0; this.scoopedCount = 0; this.bonusPaid = false; this.target = -1; this.acc = 0; this.driverT = 0;
    this.liveGroup.visible = true;

    const kind = 'delivery' in VEHICLE_SPECS ? 'delivery' : 'van';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(-633, 0.9, CZ), Math.PI / 2, 0xb84a22);
      v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
      this.van = v;
    } catch { /* no van: crates still spill */ }

    // The driver hops out and runs west along the quay.
    const d = new CharacterModel(MODELS.man);
    d.applyLook(randomLook('worker', false, () => 0.44));
    d.object.position.set(-631.5, 0, -296.5);
    d.object.rotation.y = -Math.PI / 2;
    d.whenReady.then(() => { if (!this.disposed && this.live) d.play('run', 0); }).catch(() => {});
    this.driver = d;
    this.liveGroup.add(d.object);

    // Six crates burst from the van doors, tumbling east across the quay.
    this.crates.length = 0;
    for (let i = 0; i < N_CRATES; i++) {
      this.crates.push({
        x: -630.5 + (i % 2) * 0.7, y: 1.6 + (i % 3) * 0.35, z: -300 + (i - 2.5) * 0.9,
        vx: 2.2 + i * 0.45, vy: 3.2 + (i % 3), vz: (i - 2.5) * 0.85,
        rx: i * 0.5, rz: -i * 0.35, rvx: 2.6 + i * 0.4, rvz: -2.2 - i * 0.3,
        age: 0, still: 0, settled: false, scooped: false, dirty: true,
      });
    }
    this.batch = inst.batch('box', N_CRATES, { owner: this.liveGroup });
    for (let i = 0; i < N_CRATES; i++) this.writeCrate(i);
    this.pickTarget();

    this.game.bus.emit('mission', { kind: 'start', id: 'rust-docks-quay-delivery-crash', text: 'Scoop the tumbling crates' });
    this.game.bus.emit('crime', { kind: 'quay-crash', heat: 15, position: _v.set(CX, 1, CZ) });
    this.game.hud.toast('VAN TIPPED!', `Scoop crates while they tumble - ${PAY.petty} dollars each`);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.7, position: _v.set(CX, 1, CZ) });
  }

  stop() { if (this.live) this.end(false); }

  private writeCrate(i: number) {
    const c = this.crates[i]; if (!c || !this.batch) return;
    _e.set(c.rx, i * 0.4, c.rz, 'YXZ'); _q.setFromEuler(_e);
    _m.compose(_v.set(c.x, c.y, c.z), _q, _s);
    this.batch.setMatrixAt(i, _m);
    this.batch.setColorAt(i, c.settled ? _c.setHex(0x8a6a40) : _c.setHex(0xd8a44a));
    c.dirty = false;
  }

  // Nearest unscooped crate, tumbling ones first; recomputed at 10 Hz.
  private pickTarget() {
    const p = this.game.player.position;
    let best = -1, bestD = 1e9;
    for (let i = 0; i < this.crates.length; i++) {
      const c = this.crates[i];
      if (!c || c.scooped) continue;
      const d = (c.x - p.x) ** 2 + (c.z - p.z) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    // Prefer a tumbling crate if one is within reach, even if a settled one is closer.
    for (let i = 0; i < this.crates.length; i++) {
      const c = this.crates[i];
      if (!c || c.scooped || c.settled) continue;
      const d = (c.x - p.x) ** 2 + (c.z - p.z) ** 2;
      if (d < 36 && d < bestD + 36) { best = i; break; }
    }
    this.target = best;
  }

  private scoop(i: number) {
    const c = this.crates[i]; if (!this.live || !c || c.scooped) return;
    c.scooped = true; this.scoopedCount++;
    if (this.batch) this.batch.handles[i]?.setVisible(false);
    if (!c.settled) {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'quay crate scooped on the tumble' });
      this.game.hud.toast(`TUMBLE SCOOP ${this.clean}/${N_CRATES}`, `+${PAY.petty} dollars - still rolling`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.55, position: _v.set(c.x, 1, c.z) });
      if (this.clean >= N_CRATES && !this.bonusPaid) {
        this.bonusPaid = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'all six crates scooped on the tumble' });
        this.game.hud.toast('CLEAN SWEEP', `All six on the tumble - bonus +${PAY.job} dollars`);
      }
    } else {
      this.remain = Math.max(0, this.remain - 10);
      this.game.hud.toast('SETTLED!', 'Too late - that one cost 10 seconds');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _v.set(c.x, 1, c.z) });
    }
    if (this.scoopedCount >= N_CRATES) { this.end(this.clean >= N_CRATES); return; }
    if (this.remain <= 0) this.end(false);
  }

  private end(ok: boolean) {
    if (!this.live) return;
    this.live = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'rust-docks-quay-delivery-crash' });
    if (ok) this.game.hud.toast('QUAY SAVED', `${this.clean} tumbling scoops`);
    this.cleanupLive();
    this.setHud('');
    this.nextAuto = this.game.time + 300; // next crash in 5 real minutes
  }

  private cleanupLive() {
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) {
      try { this.game.removeVehicle(this.van); } catch { /* already gone */ }
    }
    this.van = null;
    if (this.driver) { this.liveGroup.remove(this.driver.object); this.driver = null; }
    if (this.batch) { this.batch.dispose(); this.batch = null; }
    this.crates.length = 0;
    this.liveGroup.visible = false;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 >= NEAR * NEAR) {
      this.group.visible = false; this.setHud(''); return;
    }
    this.group.visible = true;
    if (!this.live && this.game.time >= this.nextAuto) this.start();
    if (!this.live) { this.setHud(''); return; }

    this.remain -= d;
    if (this.remain <= 0) { this.end(false); return; }
    this.game.frameBlips.push(this.blip);

    // Crate physics: bounce, roll and slow. Settle flags are judged at 10 Hz below.
    for (let i = 0; i < this.crates.length; i++) {
      const c = this.crates[i];
      if (!c || c.scooped || c.settled) continue;
      c.age += d;
      c.vy -= 9.8 * d;
      c.x += c.vx * d; c.y += c.vy * d; c.z += c.vz * d;
      c.rx += c.rvx * d; c.rz += c.rvz * d;
      if (c.y <= 0.62) {
        c.y = 0.62;
        if (Math.abs(c.vy) > 1.2) { c.vy = -c.vy * 0.45; c.vx *= 0.8; c.vz *= 0.8; c.rvx *= 0.7; c.rvz *= 0.7; }
        else {
          c.vy = 0;
          const f = Math.max(0, 1 - 0.55 * d);
          c.vx *= f; c.vz *= f; c.rvx *= f; c.rvz *= f;
        }
      }
      if (c.x < -642) { c.x = -642; c.vx = Math.abs(c.vx) * 0.5; }
      if (c.x > -622) { c.x = -622; c.vx = -Math.abs(c.vx) * 0.5; }
      if (c.z < -306) { c.z = -306; c.vz = Math.abs(c.vz) * 0.5; }
      if (c.z > -294) { c.z = -294; c.vz = -Math.abs(c.vz) * 0.5; }
      c.dirty = true;
      if (c.dirty) this.writeCrate(i);
    }

    // 10 Hz: settle checks + scoop target. Crates that have rolled still for
    // 0.4 s (or run past 7 s) settle - after that a scoop costs 10 seconds.
    this.acc += d;
    if (this.acc >= 0.1) {
      this.acc -= 0.1;
      for (const c of this.crates) {
        if (!c || c.scooped || c.settled) continue;
        const still = c.y <= 0.63 && Math.abs(c.vx) < 0.5 && Math.abs(c.vz) < 0.5 && Math.abs(c.rvx) < 0.9 && Math.abs(c.rvz) < 0.9;
        c.still = still ? c.still + 0.1 : 0;
        if (c.still >= 0.4 || c.age > 7) { c.settled = true; c.dirty = true; }
      }
      this.pickTarget();
      for (let i = 0; i < this.crates.length; i++) if (this.crates[i]?.dirty) this.writeCrate(i);
    }

    // Driver: sprint west for 2.5 s, then stand by the van.
    if (this.driver) {
      this.driverT += d;
      if (this.driverT < 2.5) {
        this.driver.object.position.x -= 2.2 * d;
        this.driver.locomote(2.2);
      } else this.driver.locomote(0);
      if (this.driverT < 120 && (cam.x + 629) ** 2 + (cam.z + 300) ** 2 < 14400) this.driver.update(d);
    }

    const p = this.game.player.position;
    const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 196;
    const c = this.target >= 0 ? this.crates[this.target] : undefined;
    if (!this.game.dead && !this.game.player.vehicle && near && c && !c.scooped) {
      const tumbling = !c.settled;
      const idx = this.target;
      (this.game as any).interact?.offer({
        id: 'rust-docks-quay-delivery-crash-scoop', x: c.x, y: 1, z: c.z, r: 4, priority: 8,
        hold: 1,
        label: tumbling ? `SCOOP IT! Rolling - ${this.clean}/${N_CRATES}` : `Scoop settled crate - costs 10 s, ${this.clean}/${N_CRATES}`,
        act: () => this.scoop(idx),
      });
      this.setHud(tumbling ? `SCOOP ON THE TUMBLE ${this.clean}/${N_CRATES} - ${Math.ceil(this.remain)}s left` : `Crate settled - scoop costs 10 s - ${Math.ceil(this.remain)}s left`);
    } else {
      this.setHud(near ? `Quay crash - ${this.scoopedCount}/${N_CRATES} scooped, ${Math.ceil(this.remain)}s` : '');
    }
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible, clean: this.clean, scooped: this.scoopedCount,
      need: N_CRATES, crates: this.crates.filter((c) => !c.scooped).length,
      tumbling: this.crates.filter((c) => !c.scooped && !c.settled).length,
      remain: Math.max(0, Math.ceil(this.remain)), hasVan: !!this.van,
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.cleanupLive();
    this.ring?.remove();
    this.plinthGeo?.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).rustDocksQuayDeliveryCrash;
  }
}
