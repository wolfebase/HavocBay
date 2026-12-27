import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = -910, CZ = -1356;
const NEAR = 300;
const RUN_TIME = 300;
const FRONT_START = CX - 70;
const FRONT_HALF = 115;
const LEGS: readonly (readonly [number, number])[] = [[42, 58], [84, -52], [126, 50], [168, -58]];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();

export class StormFrontOutrun implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private leg = 0;
  private timeLeft = RUN_TIME;
  private frontX = FRONT_START;
  private frontPause = 0;
  private checkAcc = 0;
  private headOnCd = 0;
  private prevX = CX; private prevZ = CZ;
  private wxHeld: string | null = null;
  private car: Vehicle | null = null;
  private frontGeo = new THREE.BoxGeometry(3, 30, FRONT_HALF * 2);
  private frontMat = mats.uniqueBasic({ color: 0x33465e, transparent: true, opacity: 0.42, depthWrite: false, side: THREE.DoubleSide });
  private front = new THREE.Mesh(this.frontGeo, this.frontMat);
  private rings!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#7fd4ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).stormFrontOutrun = this;
    this.group.name = 'storm-front-outrun';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.placeRings();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fe0ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private ground(x: number, z: number): number {
    try { return this.game.city?.heightAt(x, z) ?? 84; } catch { return 84; }
  }

  private build() {
    const gy = this.ground(CX, CZ);
    props.add(this.group, 'gantry', { x: CX, y: this.ground(CX, CZ - 2), z: CZ, rotY: Math.PI / 2, text: 'STORM FRONT', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX + 12, y: this.ground(CX + 12, CZ + 4), z: CZ + 4, rotY: 0.3, color: 0x35e0ff });
    props.add(this.group, 'neon', { x: CX + 12, y: this.ground(CX + 12, CZ - 6) + 4.2, z: CZ - 6, rotY: -Math.PI / 2, text: 'STORM', color: 0x35e0ff });
    props.add(this.group, 'floodlight', { x: CX + 12, y: this.ground(CX + 12, CZ - 12), z: CZ - 12, rotY: Math.PI });
    props.add(this.group, 'lamp', { x: CX - 6, y: this.ground(CX - 6, CZ + 10), z: CZ + 10 });
    props.add(this.group, 'cones', { x: CX - 4, y: this.ground(CX - 4, CZ + 14), z: CZ + 14, rotY: 0.2, color: 0xff8830 });
    props.add(this.group, 'barrels', { x: CX - 10, y: this.ground(CX - 10, CZ - 8), z: CZ - 8, rotY: 0.5, color: 0x35e0ff });
    this.front.position.set(this.frontX, gy + 15, CZ);
    this.front.renderOrder = 3;
    this.front.castShadow = false;
    this.group.add(this.front);
    if (!this.car) this.spawnDisplayCar();
  }

  private spawnDisplayCar() {
    try {
      this.car = this.game.spawnVehicle('sports', new THREE.Vector3(CX - 6, this.ground(CX - 6, CZ + 6) + 0.9, CZ + 6), Math.PI / 2, 0x2a6fd8);
    } catch { this.car = null; }
  }

  private placeRings() {
    this.rings = inst.batch('ring', LEGS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2) });
    for (let i = 0; i < LEGS.length; i++) {
      const [ox, oz] = LEGS[i];
      _m.makeTranslation(CX + ox, this.ground(CX + ox, CZ + oz) + 0.15, CZ + oz);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(0x7fd4ff));
    }
    this.rings.visible = false;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private weather(): { name?: string; setWeather?: (n: string, i?: boolean) => void } | undefined {
    try { return (this.game as any).weather as { name?: string; setWeather?: (n: string, i?: boolean) => void } | undefined; } catch { return undefined; }
  }

  private setWeather(name: string) {
    const w = this.weather();
    if (w?.setWeather) { try { w.setWeather(name); } catch { /* weather optional */ } }
  }

  start() {
    if (this.active || this.disposed) return;
    const w = this.weather();
    this.wxHeld = w?.name ?? null;
    this.setWeather('storm');
    this.active = true;
    this.leg = 0;
    this.timeLeft = RUN_TIME;
    this.frontX = FRONT_START;
    this.frontPause = 0;
    this.checkAcc = 0;
    this.headOnCd = 0;
    const p = this.game.player.position;
    this.prevX = p.x; this.prevZ = p.z;
    this.rings.visible = true;
    this.refreshRingColors();
    this.game.bus.emit('mission', { kind: 'start', id: 'storm-front-outrun', text: 'Outrun the storm front' });
    this.game.hud.toast('STORM FRONT', 'Skirt the flank - never drive straight at the wall');
    if (!this.game.player.vehicle) {
      if (!this.car || this.car.destroyed) this.spawnDisplayCar();
      this.game.hud.toast('GET IN THE CAR', 'Then skirt the front');
    }
  }

  stop() {
    if (!this.active) return;
    this.endRun(false, false);
  }

  private endRun(won: boolean, wet: boolean) {
    this.active = false;
    this.rings.visible = false;
    if (this.wxHeld) this.setWeather(this.wxHeld);
    this.wxHeld = null;
    this.frontX = FRONT_START;
    this.front.position.x = this.frontX;
    this.game.bus.emit('mission', { kind: won ? 'pass' : 'fail', id: 'storm-front-outrun' });
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'storm front outrun' });
      this.game.hud.toast('OUTRUN!', `+${PAY.big} dollars - ahead of the front`);
    } else if (wet) {
      this.game.bus.emit('cash', { amount: -200, reason: 'storm front wall' });
      this.game.hud.toast('DRENCHED', 'The wall caught you - 200 dollars soaked');
    } else {
      this.game.hud.toast('THE FRONT WINS', 'Run the 4 legs in time');
    }
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  private refreshRingColors() {
    for (let i = 0; i < LEGS.length; i++) {
      this.rings.setColorAt(i, _c.setHex(i < this.leg ? 0x3cdc5a : i === this.leg ? 0x7fd4ff : 0x445566));
    }
  }

  private checkFront(d: number) {
    const p = this.game.player.position;
    const vx = (p.x - this.prevX) / Math.max(d, 0.001);
    const vz = (p.z - this.prevZ) / Math.max(d, 0.001);
    this.prevX = p.x; this.prevZ = p.z;
    this.headOnCd = Math.max(0, this.headOnCd - d);
    if (this.frontPause > 0) this.frontPause -= d;
    const gap = p.x - this.frontX;
    const toward = -vx;
    const lateral = Math.abs(vz);
    const headOn = toward > 6 && gap < 40;
    const flank = lateral > 6 && toward < 3;
    const factor = this.frontPause > 0 ? 0 : headOn ? 2.3 : flank ? 0.45 : 1;
    this.frontX += 6 * factor * d;
    if (headOn && this.headOnCd <= 0) {
      this.headOnCd = 5;
      this.timeLeft -= 10;
      this.game.hud.toast('HEAD-ON!', 'The front surges - skirt the flank - 10s lost');
    }
    this.front.position.x = this.frontX;
    this.front.position.y = this.ground(this.frontX, CZ) + 15;
    if (gap < 3 && Math.abs(p.z - CZ) < FRONT_HALF) { this.endRun(false, true); return; }
    if (this.leg < LEGS.length) {
      const [ox, oz] = LEGS[this.leg];
      const dx = p.x - (CX + ox), dz = p.z - (CZ + oz);
      if (dx * dx + dz * dz < 169) {
        this.leg++;
        this.frontPause = 2.5;
        this.refreshRingColors();
        this.game.bus.emit('mission', { kind: 'checkpoint', id: 'storm-front-outrun' });
        this.game.hud.toast(`LEG ${this.leg}/4`, this.leg >= LEGS.length ? 'You beat the front' : 'Front stalls - keep going');
        if (this.leg >= LEGS.length) this.endRun(true, false);
      }
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const hour = this.game.gfx.timeOfDay;
    const inHours = hour >= 11 && hour < 19;
    if (!this.active) {
      if (inHours && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'storm-front-outrun', x: CX, y: this.ground(CX, CZ) + 1, z: CZ, r: 6, priority: 3,
            label: `Outrun the storm front - ${PAY.big} dollars`, vehicleOk: true,
            act: () => this.start(),
          });
          this.setHud('Storm front outrun - skirt the flank');
        } else this.setHud('');
      this.frontMat.opacity = 0.3 + Math.sin(this.game.time * 1.2) * 0.06;
    } else {
      this.checkAcc += d;
      if (this.checkAcc >= 0.1) {
        this.checkFront(this.checkAcc);
        this.checkAcc = 0;
      }
      if (this.active) {
        this.timeLeft -= d;
        this.frontMat.opacity = 0.45 + Math.sin(this.game.time * 6) * 0.12;
        if (this.leg < LEGS.length) {
          this.blip.x = CX + LEGS[this.leg][0]; this.blip.z = CZ + LEGS[this.leg][1];
          this.game.frameBlips.push(this.blip);
        }
        this.setHud(`STORM LEG ${Math.min(this.leg + 1, 4)}/4 - ${Math.max(0, Math.ceil(this.timeLeft))}s left - skirt the flank`);
        if (this.timeLeft <= 0) this.endRun(false, false);
      }
    }
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible && this.front.visible,
      leg: this.leg,
      frontX: Math.round(this.frontX),
      timeLeft: Math.round(this.timeLeft),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.rings?.dispose();
    this.frontGeo.dispose();
    this.frontMat.dispose();
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).stormFrontOutrun;
  }
}
