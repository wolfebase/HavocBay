import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -205;
const CZ = -246;
const NEAR = 300;
const RUN_TIME = 240;
const FADE_TARGET = 0.15;
const STOP_SPEED = 0.35;
const ROLL_SPEED = 1.2;
const CAPTURE_R = 14;
const CORNERS: readonly (readonly [number, number])[] = [
  [-246, -246], [-246, -164], [-164, -164], [-164, -246],
];
const _v = new THREE.Vector3();

export class InvisibleCar implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private car: Vehicle | null = null;
  private fallback: THREE.Group | null = null;
  private fallbackMat: THREE.MeshStandardMaterial | null = null;
  private fadeMats: { mat: THREE.Material & { opacity: number; transparent: boolean; depthWrite: boolean }; baseOpacity: number; baseTransparent: boolean }[] = [];
  private targetRing!: InstHandle;
  private ghostRing!: InstHandle;
  private blip: Blip = { x: CORNERS[0][0], z: CORNERS[0][1], color: '#59f2ff', size: 10 };

  private running = false;
  private idx = 0;
  private timeLeft = 0;
  private faded = false;
  private vanished = false;
  private opacity = 1;
  private stopT = 0;
  private tickAcc = 0;
  private warnT = 0;
  private ghostVisible = true;

  constructor(private game: Game) {
    (game as any).invisibleCar = this;
    this.group.name = 'invisible-car';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#8ef4ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.spawnCar();
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stop(); });
  }

  private build() {
    props.add(this.group, 'sign', { x: CX, z: CZ + 11.5, rotY: Math.PI, text: 'GHOST', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX + 7, z: CZ + 11.5 });
    props.add(this.group, 'lamp', { x: CX - 7, z: CZ + 11.5 });
    props.add(this.group, 'crates', { x: CX - 11, z: CZ + 11, rotY: 0.3 });
    props.add(this.group, 'cones', { x: CX + 11, z: CZ + 11.5, rotY: Math.PI });
    props.add(this.group, 'barrels', { x: CX + 12, z: CZ + 12.5 });
    this.targetRing = inst.add('ring', { x: CORNERS[0][0], y: 0.06, z: CORNERS[0][1], scale: CAPTURE_R, color: 0x59f2ff, owner: this.group, visible: false });
    this.ghostRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.2, color: 0x59f2ff, owner: this.group, visible: false });
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed && this.game.vehicles?.includes(this.car)) return;
    this.car = null;
    this.fadeMats = [];
    if (this.fallback) { this.group.remove(this.fallback); this.fallback = null; }
    const spawn = (this.game as any).spawnVehicle as ((kind: string, pos: THREE.Vector3, yaw: number, color?: number) => Vehicle) | undefined;
    if (typeof spawn === 'function') {
      try {
        this.car = spawn.call(this.game, 'sedan-sports', new THREE.Vector3(CX - 6, 0.9, CZ + 7.75), Math.PI / 2, 0x59c8e8);
        if (this.car) this.car.input.handbrake = true;
        return;
      } catch { this.car = null; }
    }
    this.fallbackMat = mats.unique({ color: 0x59c8e8, roughness: 0.35, metalness: 0.6 });
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.55, 4.4), this.fallbackMat);
    body.position.y = 0.55;
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.5, 2.1), this.fallbackMat);
    cabin.position.set(0, 1.05, -0.3);
    g.add(body, cabin);
    g.position.set(CX - 6, 0, CZ + 7.75);
    g.rotation.y = Math.PI / 2;
    this.group.add(g);
    this.fallback = g;
  }

  private captureMaterials() {
    if (this.fallbackMat) {
      if (!this.fadeMats.some((f) => f.mat === this.fallbackMat)) {
        this.fadeMats.push({ mat: this.fallbackMat, baseOpacity: 1, baseTransparent: false });
      }
      return;
    }
    const car = this.car;
    if (!car || car.destroyed) return;
    const seen = new Set<THREE.Material>();
    car.mesh.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const list = Array.isArray(m.material) ? m.material : [m.material];
      for (const src of list) {
        if (!src || seen.has(src)) continue;
        seen.add(src);
        if ((m.userData as any).ghostCloned) continue;
        const c = src.clone();
        (c as any).transparent = true;
        if (Array.isArray(m.material)) m.material = m.material.map((x) => (x === src ? c : x));
        else m.material = c;
        m.userData.ghostCloned = true;
        if (!this.fadeMats.some((f) => f.mat === c)) {
          this.fadeMats.push({ mat: c as any, baseOpacity: 1, baseTransparent: (src as any).transparent === true });
        }
      }
    });
  }

  private applyOpacity() {
    for (const f of this.fadeMats) {
      f.mat.transparent = true;
      f.mat.opacity = f.baseTransparent ? f.baseOpacity * this.opacity : this.opacity;
      f.mat.depthWrite = this.opacity > 0.9;
      f.mat.needsUpdate = true;
    }
  }

  private setFade(target: boolean) {
    if (target === this.faded) return;
    this.faded = target;
    if (target) {
      this.vanished = true;
      this.game.hud.toast('VANISHED', 'Cops lose your trail - stay stopped');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: _v.set(CX, 1, CZ) });
      this.addHeat(-10);
    }
  }

  private addHeat(h: number) {
    try { this.game.wanted?.addHeat?.(h); } catch { /* wanted optional */ }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 19 || h < 1;
  }

  start() {
    if (this.running || this.disposed) return;
    this.spawnCar();
    this.captureMaterials();
    this.running = true;
    this.idx = 0;
    this.timeLeft = RUN_TIME;
    this.faded = false;
    this.vanished = false;
    this.opacity = 1;
    this.stopT = 0;
    this.tickAcc = 0;
    this.blip.x = CORNERS[0][0]; this.blip.z = CORNERS[0][1];
    this.targetRing.set(CORNERS[0][0], 0.06, CORNERS[0][1], CAPTURE_R);
    this.targetRing.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'invisible-car', text: 'Ghost run: stop to vanish, hit 4 corners' });
    this.game.hud.toast('GHOST RUN', 'Stop 1.5 s to vanish - then creep to the blip');
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.setFade(false);
    this.targetRing.setVisible(false);
    this.ghostRing.setVisible(false);
    this.game.bus.emit('mission', { kind: 'abandon', id: 'invisible-car' });
    this.setHud('');
  }

  busy(): boolean { return this.running; }

  private finish(win: boolean) {
    const was = this.running;
    this.running = false;
    this.setFade(false);
    this.targetRing.setVisible(false);
    this.ghostRing.setVisible(false);
    this.setHud('');
    if (!was) return;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'ghost run complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'invisible-car' });
      this.game.hud.toast('GHOST RUN COMPLETE', `+${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'invisible-car' });
      this.game.hud.toast('GHOST RUN OVER', 'The trail went cold');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private ghostPos(out: THREE.Vector3): boolean {
    if (this.car && !this.car.destroyed) { out.copy(this.car.position); return true; }
    if (this.fallback) { out.copy(this.fallback.position); return true; }
    return false;
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz <= NEAR * NEAR;
    if (!this.group.visible) { if (this.running) this.setHud(''); return; }

    const p = this.game.player.position;
    const drivingGhost = !!this.car && !this.car.destroyed && this.game.player.vehicle === this.car;
    const speed = this.car && !this.car.destroyed ? Math.abs(this.car.speed) : (this.game.player.vehicle?.speed ?? 0);

    if (!this.running) {
      if (this.faded) this.setFade(false);
      this.ghostRing.setVisible(false);
      this.setHud('');
      if (this.open() && !this.game.dead && (p.x - CX) ** 2 + (p.z - (CZ + 9)) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'invisible-car-start', x: CX, y: 1, z: CZ + 9, r: 6, priority: 5, vehicleOk: true,
          label: `GHOST RUN - stop to vanish, 4 corners, ${PAY.job} dollars each`,
          act: () => this.start(),
        });
      }
      return;
    }

    (this.game as any).interact?.offer({
      id: 'invisible-car-abandon', x: CX, y: 1, z: CZ + 9, r: 6, priority: 4, vehicleOk: true,
      label: 'Abandon ghost run',
      act: () => this.stop(),
    });

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    this.warnT -= d;

    if (drivingGhost && speed < STOP_SPEED) this.stopT += d; else this.stopT = 0;

    this.tickAcc += d;
    if (this.tickAcc >= 1) {
      this.tickAcc = 0;
      if (drivingGhost) {
        if (this.faded && speed > ROLL_SPEED) {
          this.addHeat(10);
          this.timeLeft -= 10;
          this.setFade(false);
          this.stopT = 0;
          this.game.hud.toast('ROLLING FADED', '+10 heat, -10 s - stay still');
        } else if (!this.faded && this.stopT >= 1.5) {
          this.setFade(true);
        } else if (this.faded && speed < STOP_SPEED) {
          this.addHeat(-4);
        }
      } else if (this.faded) {
        this.setFade(false);
      }
    }

    const targetOpacity = this.faded ? FADE_TARGET : 1;
    if (Math.abs(this.opacity - targetOpacity) > 0.004) {
      this.opacity += (targetOpacity - this.opacity) * Math.min(1, d * 7);
      if (Math.abs(this.opacity - targetOpacity) < 0.01) this.opacity = targetOpacity;
      this.applyOpacity();
    }

    if (this.ghostPos(_v)) {
      this.ghostRing.set(_v.x, 0.06, _v.z, this.faded ? 3.4 : 2.6);
      this.ghostRing.setVisible(this.faded || drivingGhost);
      if (this.faded) this.ghostRing.setColor(0x59f2ff);
    }

    const corner = CORNERS[this.idx];
    this.blip.x = corner[0]; this.blip.z = corner[1];
    this.game.frameBlips.push(this.blip);
    const cd = (p.x - corner[0]) ** 2 + (p.z - corner[1]) ** 2;
    if (cd < CAPTURE_R * CAPTURE_R) {
      if (this.vanished) {
        this.vanished = false;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'ghost corner' });
        this.game.bus.emit('mission', { kind: 'checkpoint', id: 'invisible-car' });
        this.game.hud.toast(`CORNER ${this.idx + 1}/4`, `+${PAY.job} dollars`);
        this.idx++;
        if (this.idx >= CORNERS.length) { this.finish(true); return; }
        this.targetRing.set(CORNERS[this.idx][0], 0.06, CORNERS[this.idx][1], CAPTURE_R);
        this.targetRing.setColor(0x59f2ff);
      } else if (this.warnT <= 0) {
        this.warnT = 3;
        this.game.hud.toast('VANISH FIRST', 'Stop for 1.5 s, then reach the corner');
      }
    }

    const state = this.faded ? 'VANISHED - stay stopped' : drivingGhost ? (this.stopT > 0.15 ? `stopping... ${Math.min(1.5, this.stopT).toFixed(1)} / 1.5 s` : 'stop to vanish') : 'get in the GHOST car';
    this.setHud(`GHOST ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s - ${state}`);
  }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible && !this.disposed,
      ghostVisible: this.ghostVisible,
      faded: this.faded,
      vanished: this.vanished,
      corner: this.idx,
      timeLeft: Math.max(0, Math.round(this.timeLeft)),
      opacity: Number(this.opacity.toFixed(2)),
      hasCar: !!this.car || !!this.fallback,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setFade(false);
    this.opacity = 1;
    this.applyOpacity();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.targetRing?.remove();
    this.ghostRing?.remove();
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry) m.geometry.dispose();
    });
    this.fadeMats = [];
    delete (this.game as any).invisibleCar;
  }
}
