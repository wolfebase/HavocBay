import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

// Sunset Sand Delivery Crash: the delivery van tips on the sand, boxes launch and knock
// each other toward the surf. The fun is stopping the cascade, not fixing the van.
const CX = 205, CZ = 540;
const VAN_X = 205, VAN_Z = 538;
const WATER_Z = 573;
const NEAR = 300;
const N_BOX = 8;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _s = new THREE.Vector3();
const _pos = new THREE.Vector3();
const _imp = { x: 0, y: 0, z: 0 };

type BoxState = 'queued' | 'live' | 'rest' | 'stopped' | 'surf';
interface Box { x: number; z: number; vx: number; vz: number; yaw: number; spin: number; state: BoxState }

export class SunsetSandDeliveryCrash implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private boxes: InstBatch;
  private van: Vehicle | null = null;
  private driver: CharacterModel | null = null;
  private ring: ReturnType<typeof inst.add>;
  private blip: Blip = { x: CX, z: CZ + 6, color: '#ff9a3d', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private tLeft = 0;
  private nextCrash = 20; // first crash soon after boot, then every 5 real minutes
  private simAcc = 0;
  private launchAcc = 0;
  private launched = 0;
  private stopped = 0;
  private surfed = 0;
  private bonusPaid = false;
  private items: Box[] = [];
  private lastOfferBox = -1;

  constructor(private game: Game) {
    (game as any).sunsetSandDeliveryCrash = this;
    this.group.name = 'sunset-sand-delivery-crash';
    this.game.gfx.scene.add(this.group);
    // At rest: only the DELIVERY sign and one ring. Van, driver and boxes appear only during a crash.
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 8, text: 'DELIVERY', color: 0xff9a3d });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.0, color: 0xff9a3d, owner: this.group });
    this.boxes = inst.batch('box', N_BOX, { owner: this.group, base: _m.makeScale(0.9, 0.9, 0.9) });
    this.boxes.visible = false;
    for (let i = 0; i < N_BOX; i++) this.items.push({ x: VAN_X, z: VAN_Z, vx: 0, vz: 0, yaw: 0, spin: 0, state: 'queued' });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.live; }

  private spawnVan() {
    this.clearVan();
    try {
      const v = this.game.spawnVehicle('delivery', new THREE.Vector3(VAN_X, 0.9, VAN_Z), 0, 0xff8a2e);
      v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
      this.van = v;
    } catch { this.van = null; }
  }

  private clearVan() {
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) {
      try { this.game.removeVehicle(this.van); } catch { /* gone */ }
    }
    this.van = null;
  }

  private clearDriver() {
    if (this.driver) { try { this.group.remove(this.driver.object); } catch { /* gone */ } this.driver = null; }
  }

  private spawnDriver() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.31));
      m.object.position.set(CX - 3, 0, CZ - 5);
      m.object.rotation.y = 0.6;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.driver = m;
    } catch { this.driver = null; }
  }

  start() { if (!this.live && !this.disposed) this.startCrash(); }

  private startCrash() {
    this.live = true;
    this.tLeft = 60 + Math.random() * 30;
    this.launched = 0; this.stopped = 0; this.surfed = 0; this.bonusPaid = false;
    this.launchAcc = 0; this.simAcc = 0; this.lastOfferBox = -1;
    for (let i = 0; i < N_BOX; i++) {
      const b = this.items[i];
      b.x = VAN_X; b.z = VAN_Z; b.vx = 0; b.vz = 0; b.yaw = 0; b.spin = 0; b.state = 'queued';
    }
    this.boxes.visible = true;
    for (let i = 0; i < N_BOX; i++) this.boxes.handles[i].setVisible(false);
    this.spawnVan();
    this.spawnDriver();
    // Tip the van onto the sand, then let the boxes do the talking.
    if (this.van && !this.van.destroyed) {
      try {
        _imp.x = 0; _imp.y = 900; _imp.z = 1400;
        this.van.body.applyImpulse(_imp, true);
        this.van.body.setAngvel({ x: 0, y: 0, z: 2.4 }, true);
      } catch { /* boxes still launch */ }
    }
    this.game.hud.toast('VAN TIPPED!', 'Stop the boxes before the surf');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.6, position: _pos.set(VAN_X, 1, VAN_Z) });
  }

  private endCrash() {
    this.live = false;
    this.boxes.visible = false;
    for (const h of this.boxes.handles) h.setVisible(false);
    this.clearVan();
    this.clearDriver();
    this.nextCrash = this.game.time + 300;
    this.game.hud.toast('CASCADE OVER', `${this.stopped} stopped, ${this.surfed} in the surf`);
    this.setHud('');
  }

  stop() { if (this.live) this.endCrash(); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private launchNext() {
    const b = this.items[this.launched++];
    b.x = VAN_X + (Math.random() * 2.4 - 1.2);
    b.z = VAN_Z + 2.2;
    b.vx = (Math.random() * 2 - 1) * 0.6;
    b.vz = 3.6 + Math.random() * 1.4;
    b.yaw = (Math.random() - 0.5) * 0.8;
    b.spin = (Math.random() - 0.5) * 1.2;
    b.state = 'live';
    this.boxes.handles[this.launched - 1].setVisible(true);
    this.boxes.handles[this.launched - 1].setColor(Math.random() < 0.5 ? 0xd8a24a : 0x8a6a3a);
  }

  private stepBoxes(d: number) {
    for (let i = 0; i < N_BOX; i++) {
      const b = this.items[i];
      if (b.state !== 'live') continue;
      b.x += b.vx * d; b.z += b.vz * d; b.yaw += b.spin * d;
      const sp = Math.hypot(b.vx, b.vz);
      if (sp > 0) { const f = Math.max(0, sp - 1.15 * d) / sp; b.vx *= f; b.vz *= f; }
      if (Math.hypot(b.vx, b.vz) < 0.45) b.state = 'rest';
      if (b.z >= WATER_Z) { this.hitWater(i); continue; }
      // Chain: a moving box knocks a slower or resting one onward.
      for (let j = 0; j < N_BOX; j++) {
        if (j === i) continue;
        const o = this.items[j];
        if (o.state !== 'live' && o.state !== 'rest') continue;
        const dx = o.x - b.x, dz = o.z - b.z;
        if (dx * dx + dz * dz < 1.1) {
          const oSp = Math.hypot(o.vx, o.vz), bSp = Math.hypot(b.vx, b.vz);
          if (bSp > oSp + 0.3) {
            o.vx = b.vx * 0.88; o.vz = b.vz * 0.88;
            if (o.state === 'rest') { o.state = 'live'; o.spin = (Math.random() - 0.5) * 1.4; }
            b.vx *= 0.45; b.vz *= 0.45;
          }
        }
      }
    }
    for (let i = 0; i < N_BOX; i++) {
      const b = this.items[i];
      if (b.state === 'queued' || b.state === 'surf') continue;
      _e.set(0, b.yaw, 0); _q.setFromEuler(_e); _s.set(1, 1, 1);
      _m.compose(_pos.set(b.x, 0.5, b.z), _q, _s);
      this.boxes.setMatrixAt(i, _m);
    }
  }

  private hitWater(i: number) {
    const b = this.items[i];
    b.state = 'surf'; this.surfed++;
    this.boxes.handles[i].setVisible(false);
    try { this.game.wanted.addHeat(25); } catch { /* heat optional */ }
    this.game.hud.toast('BOX IN THE SURF!', '+25 heat');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/splash_001.ogg', { volume: 0.5, position: _pos.set(b.x, 1, b.z) });
    this.checkDone();
  }

  private stopBox(i: number) {
    const b = this.items[i];
    if (b.state !== 'live' && b.state !== 'rest') return;
    b.state = 'stopped'; b.vx = 0; b.vz = 0; b.spin = 0;
    this.stopped++;
    this.boxes.handles[i].setColor(0x3cdc5a);
    _e.set(0, b.yaw, 0); _q.setFromEuler(_e); _s.set(1, 1, 1);
    _m.compose(_pos.set(b.x, 0.5, b.z), _q, _s);
    this.boxes.setMatrixAt(i, _m);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'stopped a runaway box' });
    this.game.hud.toast('BOX STOPPED', `+${PAY.petty} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: _pos.set(b.x, 1, b.z) });
    if (this.stopped >= N_BOX && !this.bonusPaid) {
      this.bonusPaid = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'whole load saved' });
      this.game.hud.toast('WHOLE LOAD SAVED!', `+${PAY.job} dollars bonus`);
    }
    this.checkDone();
  }

  private checkDone() {
    if (!this.live) return;
    if (this.stopped + this.surfed >= N_BOX) this.endCrash();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { if (this.live) this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    if (this.driver && dx * dx + dz * dz < 14400) {
      if (this.live) this.driver.object.rotation.y = 0.6 + Math.sin(this.game.time * 0.8) * 0.15;
      this.driver.update(d);
    }
    if (!this.live) {
      if (this.game.time >= this.nextCrash) this.startCrash();
      else this.setHud('');
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.tLeft -= d;
    this.simAcc += d;
    while (this.simAcc >= 1 / 30) {
      this.simAcc -= 1 / 30;
      if (this.launched < N_BOX) {
        this.launchAcc += 1 / 30;
        if (this.launchAcc >= 1.1) { this.launchAcc = 0; this.launchNext(); }
      }
      this.stepBoxes(1 / 30);
      if (!this.live) return;
    }
    if (this.tLeft <= 0) { this.endCrash(); return; }
    // One offer: nearest loose box, hold 1 s to stop it.
    const p = this.game.player.position;
    let best = -1, bestD = 12.25;
    for (let i = 0; i < N_BOX; i++) {
      const b = this.items[i];
      if (b.state !== 'live' && b.state !== 'rest') continue;
      const d2 = (p.x - b.x) ** 2 + (p.z - b.z) ** 2;
      if (d2 < bestD) { bestD = d2; best = i; }
    }
    if (best >= 0 && !this.game.player.vehicle && !this.game.dead) {
      const b = this.items[best];
      (this.game as any).interact?.offer({
        id: 'sunset-sand-delivery-box', x: b.x, y: 1, z: b.z, r: 3.5, priority: 8, hold: 1,
        label: `Stop the box - +${PAY.petty} dollars`, act: () => this.stopBox(best),
      });
    }
    if (this.lastOfferBox !== best) this.lastOfferBox = best;
    this.setHud(`Stop the boxes - ${this.stopped} stopped, ${this.surfed} lost - ${Math.ceil(this.tLeft)}s`);
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible,
      stopped: this.stopped, surfed: this.surfed, launched: this.launched,
      timeLeft: Math.max(0, Math.ceil(this.tLeft)), nextCrashIn: Math.max(0, Math.ceil(this.nextCrash - this.game.time)),
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.clearVan();
    this.clearDriver();
    this.boxes.dispose();
    this.ring.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).sunsetSandDeliveryCrash;
  }
}
