import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -123, CZ = -82;
const NEAR = 300;
const HOLD_S = 6, GAPS = 3, SQUEEZE_S = 10;
const OPEN_GAP = 16, CLOSED_GAP = 5.8, CAR_HALF = 2.3;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();

interface Traffic {
  real: Vehicle | null;
  mesh: THREE.Mesh | null;
  x: number; z: number; yaw: number; dir: number; targetX: number;
}

export class DoubleParkDangle implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private cones!: InstBatch;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff5ad0', size: 9 };
  private phase: 'idle' | 'approach' | 'open' | 'squeezed' = 'idle';
  private traffic: Traffic[] = [];
  private starter: Vehicle | null = null;
  private held = 0;
  private holdT = 0;
  private lockT = 0;
  private checkAcc = 0;
  private heatCd = 0;
  private fallbackGeo: THREE.BufferGeometry | null = null;
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).doubleParkDangle = this;
    this.group.name = 'double-park-dangle';
    game.gfx.scene.add(this.group);
    this.buildDressing();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xff5ad0, owner: this.group });
    this.cones = inst.batch(prop('coneUnit'), 10, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.9, 0.45) });
    for (let i = 0; i < 10; i++) {
      _m.compose(_p.set(CX - 13.5 + i * 3, 0, CZ + 10.6), _q.identity(), _s.set(1, 1, 1));
      this.cones.setMatrixAt(i, _m);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ff9de2;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.spawnStarter();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  busy() { return this.phase !== 'idle'; }

  private buildDressing() {
    props.add(this.group, 'gantry', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'DANGLE', color: 0xff5ad0 });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 11, rotY: Math.PI, text: 'DANGLE', color: 0xff5ad0 });
    props.add(this.group, 'stall', { x: CX - 9, z: CZ + 11.5, rotY: Math.PI - 0.08, text: 'GAP GURU', color: 0xff5ad0 });
    props.add(this.group, 'crates', { x: CX + 9, z: CZ + 11.2, rotY: -0.15, color: 0xd8a24a });
    props.add(this.group, 'lamp', { x: CX - 6, z: CZ + 11 });
    props.add(this.group, 'lamp', { x: CX + 6, z: CZ + 11 });
    props.add(this.group, 'barrier', { x: CX + 13, z: CZ + 10.8, rotY: 0.1, color: 0xff5ad0 });
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const g = new THREE.BoxGeometry(1.6, 0.5, 0.5).toNonIndexed();
      g.translate(CX - 16 + i * 1.9, 0.25, CZ + 11.2);
      parts.push(g);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x2a6fd8, roughness: 0.6 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private spawnStarter() {
    if (typeof (this.game as any).spawnVehicle !== 'function') return;
    try {
      this.starter = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 15, 0.9, CZ + 7.75), -Math.PI / 2, 0x2fb8e6); // kerb bay, clear of the lanes
      if (this.starter) { this.starter.input.handbrake = true; this.starter.driver = null; }
    } catch { this.starter = null; }
  }

  private makeFallbackCar(color: number): THREE.Mesh {
    if (!this.fallbackGeo) {
      const body = new THREE.BoxGeometry(1.9, 0.7, 4.6).toNonIndexed(); body.translate(0, 0.65, 0);
      const cab = new THREE.BoxGeometry(1.7, 0.6, 2.2).toNonIndexed(); cab.translate(0, 1.25, -0.2);
      const geo = mergeGeometries([body, cab], false)!;
      body.dispose(); cab.dispose();
      this.fallbackGeo = geo; this.myGeos.push(geo);
    }
    const mesh = new THREE.Mesh(this.fallbackGeo, mats.std({ color, roughness: 0.4, metalness: 0.5 }));
    mesh.castShadow = false;
    return mesh;
  }

  private clearTraffic() {
    for (const t of this.traffic) {
      if (t.real && !t.real.destroyed && this.game.player.vehicle !== t.real) {
        try { this.game.removeVehicle(t.real); } catch { /* already gone */ }
      }
      if (t.mesh) { this.group.remove(t.mesh); }
    }
    this.traffic.length = 0;
  }

  private spawnRound() {
    this.clearTraffic();
    const defs = [
      { x: CX - 28, yaw: Math.PI / 2, dir: 1, targetX: CX - 4.2, color: 0xffd23f },
      { x: CX + 28, yaw: -Math.PI / 2, dir: -1, targetX: CX + 4.2, color: 0x3cdc5a },
    ];
    for (const d of defs) {
      let real: Vehicle | null = null;
      if (typeof this.game.spawnVehicle === 'function') {
        try {
          real = this.game.spawnVehicle('sedan', new THREE.Vector3(d.x, 0.9, CZ), d.yaw, d.color);
          real.driver = 'ai';
        } catch { real = null; }
      }
      let mesh: THREE.Mesh | null = null;
      if (!real) {
        mesh = this.makeFallbackCar(d.color);
        mesh.position.set(d.x, 0, CZ); mesh.rotation.y = d.yaw;
        this.group.add(mesh);
      }
      this.traffic.push({ real, mesh, x: d.x, z: CZ, yaw: d.yaw, dir: d.dir, targetX: d.targetX });
    }
    this.holdT = 0;
    this.phase = 'approach';
  }

  start() {
    if (this.disposed || this.phase !== 'idle') return;
    this.held = 0; this.holdT = 0; this.heatCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'double-park-dangle', text: 'Hold 3 shrinking gaps' });
    this.game.hud.toast('DANGLE', 'Slide into the gap. Hold 6 seconds x 3');
    this.spawnRound();
  }

  stop() {
    if (this.phase === 'idle') return;
    this.phase = 'idle'; this.holdT = 0; this.lockT = 0;
    this.clearTraffic();
    this.setHud('');
  }

  private gap(): number {
    if (this.traffic.length < 2) return 99;
    const a = this.traffic[0].x, b = this.traffic[1].x;
    return Math.abs(b - a) - CAR_HALF * 2;
  }

  private playerInCar() { return this.game.player.vehicle ?? null; }

  private updateTraffic(dt: number) {
    for (const t of this.traffic) {
      const err = t.targetX - t.x;
      if (t.real) {
        if (t.real.destroyed) continue;
        const dist = err * t.dir;
        t.real.input.steer = 0;
        t.real.input.handbrake = false;
        t.real.input.throttle = dist > 1.2 ? Math.min(0.85, dist * 0.12) : dist < -0.4 ? -0.35 : 0;
        t.x = t.real.position.x; t.z = t.real.position.z;
      } else if (t.mesh) {
        if (Math.abs(err) > 0.3) {
          const step = Math.sign(err) * Math.min(Math.abs(err), 2.4 * dt);
          t.x += step;
          t.mesh.position.set(t.x, 0, CZ);
        }
      }
    }
  }

  private checkGap() {
    const pv = this.playerInCar();
    if (!pv || this.traffic.length < 2) { this.holdT = Math.max(0, this.holdT - 0.1); return; }
    const pp = pv.position;
    const a = this.traffic[0], b = this.traffic[1];
    const inside = pp.x > a.x + CAR_HALF - 0.4 && pp.x < b.x - CAR_HALF + 0.4 && Math.abs(pp.z - CZ) < 3.0 && Math.abs(pv.speed) < 3.5;
    const g = this.gap();
    if (this.phase === 'approach' && g < OPEN_GAP) this.phase = 'open';
    if (g <= CLOSED_GAP) {
      if (inside) this.squeezed(); else if (this.phase === 'open') this.nextRound();
    } else if (this.phase === 'open' && inside) {
      this.holdT += 0.1;
      if (this.holdT >= HOLD_S) this.completeGap();
    }
    // sideswipe: fast, close to a traffic car, overlapping along x
    this.heatCd = Math.max(0, this.heatCd - 0.1);
    if (Math.abs(pv.speed) > 6 && this.heatCd <= 0) {
      for (const t of this.traffic) {
        if (Math.abs(pp.x - t.x) < 5.5 && Math.abs(pp.z - t.z) < 3.4) {
          try { this.game.wanted?.addHeat(10); } catch { /* wanted optional */ }
          this.game.hud.toast('SIDESWIPE', '+10 heat');
          this.heatCd = 2;
          break;
        }
      }
    }
  }

  private completeGap() {
    this.held++;
    this.game.hud.toast(`GAP HELD ${this.held}/${GAPS}`, this.held >= GAPS ? 'Gig banked!' : 'Next gap closing');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    if (this.held >= GAPS) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'double-park dangle' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'double-park-dangle' });
      this.game.hud.toast('DANGLE GIG', `+${PAY.gig} dollars`);
      this.stop();
    } else this.nextRound();
  }

  private squeezed() {
    this.game.hud.toast('SQUEEZED OUT', `Penalty: ${SQUEEZE_S} seconds`);
    this.phase = 'squeezed'; this.lockT = SQUEEZE_S; this.holdT = 0;
    this.clearTraffic();
  }

  private nextRound() {
    this.holdT = 0;
    this.spawnRound();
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
    if (!near) return;
    const hour = this.game.gfx.timeOfDay;
    const openHours = hour >= 12 && hour < 20;
    const p = this.game.player.position;
    const pNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 121;
    if (this.phase === 'idle' && openHours && pNear && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'double-park-dangle', x: CX, y: 1, z: CZ, r: 11, priority: 3, vehicleOk: true,
        label: `DANGLE - hold 3 gaps, ${PAY.gig} dollars`,
        act: () => this.start(),
      });
    }
    if (this.phase === 'idle') { this.setHud(''); return; }
    if (this.phase === 'squeezed') {
      this.lockT -= dt;
      if (this.lockT <= 0) this.nextRound();
      this.setHud(`SQUEEZED - next gap in ${Math.max(0, Math.ceil(this.lockT))}s`);
      this.ring.setVisible(false);
      return;
    }
    this.updateTraffic(dt);
    const g = this.gap();
    this.ring.setVisible(true);
    this.ring.set(CX, 0.06, CZ, 3.2 + Math.sin(this.game.time * 4) * 0.3);
    this.ring.setColor(g < OPEN_GAP ? (g <= CLOSED_GAP + 1 ? 0xff4444 : 0xffd23f) : 0xff5ad0);
    this.checkAcc += dt;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      if (this.playerInCar()) this.checkGap();
    }
    this.game.frameBlips.push(this.blip);
    this.setHud(this.playerInCar()
      ? `DANGLE ${this.held}/${GAPS}  gap ${Math.max(0, Math.round(g))}m  hold ${this.holdT.toFixed(1)}/6s`
      : `DANGLE ${this.held}/${GAPS}  gap ${Math.max(0, Math.round(g))}m - get in a car`);
  }

  debug() {
    return { active: this.phase !== 'idle', visible: this.group.visible, phase: this.phase, held: this.held, holdT: +this.holdT.toFixed(2), gap: +this.gap().toFixed(1), cars: this.traffic.length };
  }

  dispose() {
    this.disposed = true;
    this.clearTraffic();
    if (this.starter && !this.starter.destroyed && this.game.player.vehicle !== this.starter) {
      try { this.game.removeVehicle(this.starter); } catch { /* gone */ }
    }
    this.starter = null;
    this.ring.remove();
    for (const h of this.cones.handles) h.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.hud?.remove();
    delete (this.game as any).doubleParkDangle;
  }
}
