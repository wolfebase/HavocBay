/**
 * S928 - Ghost Respray Run: new paint, no stars.
 * While wanted, pull into the ghost booth at (-41, -369) and start a 4-minute
 * run: 4 blipped booths in order, hold 1.5 s at each to respray for PAY.petty
 * and -50 heat. After the second booth one patrol car converges on you, and
 * entering a booth while a unit is within 25 m fails that booth. Finishing
 * all four pays PAY.job. Shops exposes no public respray entry point (its
 * handlers are private), so respray goes through ModShop?.respray when one
 * exists and otherwise paints bodyMat directly, as GetawayGarageSwap does.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { Driver } from '../ai/Driver';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const AX = -41, AZ = -369;
const RUN_S = 240;
const HOLD_S = 1.5;
const OFFER_R = 9;
const SEE_R = 25;
const PAINTS = [0xd8121f, 0x1f6fd8, 0xf5c518, 0x19c37d, 0xff7a1a, 0xb14aed, 0xe8e8ec, 0x111318, 0x22d3ee, 0xff4fa3];
const PAINT_NAMES = ['CRIMSON', 'COBALT', 'SUNSET YELLOW', 'VERDE', 'TANGERINE', 'ULTRAVIOLET', 'GHOST WHITE', 'MIDNIGHT', 'CYAN RUSH', 'BUBBLEGUM'];
// Booths 41 m apart on pavements: the street-line booths sit 12 m off their
// street (z -328 / -246), the others mid-block, so no booth stands in a lane.
const BOOTHS: { x: number; z: number; name: string }[] = [
  { x: -41, z: -369, name: 'GHOST BOOTH' },
  { x: -29, z: -316, name: 'NEON BAY' },
  { x: -41, z: -287, name: 'QUIET GARAGE' },
  { x: -29, z: -234, name: 'LAST LANE SPRAY' },
];

interface WantedLike { level: number; heat: number; addHeat(h: number): void; units: { car: Vehicle; sees?: boolean }[] }

export class GhostResprayRun implements System {
  static anchor = { x: AX, z: AZ, r: 70 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private beam: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: AX, z: AZ, color: '#22d3ee', size: 9 };
  private active = false;
  private index = 0;
  private timeLeft = 0;
  private enteredSeen = false;
  private cooldownUntil = 0;
  private patrol: { car: Vehicle; driver: Driver } | null = null;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).ghostResprayRun = this;
    this.group.name = 'ghost-respray-run';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: AX, y: 0.06, z: AZ, scale: 3, color: 0x22d3ee, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: AX, y: 0, z: AZ, sx: 1.4, sy: 24, sz: 1.4, color: 0x22d3ee, owner: this.group, visible: false });
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#aef4ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      d.style.display = 'none';
      game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'busted'); });
  }

  private build(): void {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, color: number) => {
      const geo = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      const c = new THREE.Color(color);
      const n = geo.attributes.position.count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      geo.translate(x, y, z);
      parts.push(geo);
    };
    for (const b of BOOTHS) {
      add(7, 0.25, 5, b.x, 0.12, b.z, 0x1d2a30);        // pad
      add(7, 0.3, 0.3, b.x, 2.6, b.z - 2.4, 0x22d3ee);  // canopy front bar
      add(7, 0.3, 0.3, b.x, 2.6, b.z + 2.4, 0x22d3ee);  // canopy back bar
      add(0.25, 2.6, 0.25, b.x - 3.3, 1.3, b.z - 2.4, 0x8a929a); // posts
      add(0.25, 2.6, 0.25, b.x + 3.3, 1.3, b.z - 2.4, 0x8a929a);
      add(0.25, 2.6, 0.25, b.x - 3.3, 1.3, b.z + 2.4, 0x8a929a);
      add(0.25, 2.6, 0.25, b.x + 3.3, 1.3, b.z + 2.4, 0x8a929a);
      add(1.6, 1.0, 0.5, b.x, 0.5, b.z - 1.2, 0x2a4a55); // spray cabinet
      add(0.4, 1.4, 0.4, b.x + 2.2, 0.7, b.z + 1.4, 0xd8b13a); // paint drum
      add(0.4, 1.4, 0.4, b.x - 2.2, 0.7, b.z + 1.4, 0x3a6fd8);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private wanted(): WantedLike | undefined { return (this.game as any).wanted as WantedLike | undefined; }

  private dist2(ax: number, az: number, bx: number, bz: number): number {
    const dx = ax - bx, dz = az - bz;
    return dx * dx + dz * dz;
  }

  private seenNear(x: number, z: number): boolean {
    const w = this.wanted();
    if (w) for (const u of w.units) {
      if (!u.car || u.car.destroyed) continue;
      if (this.dist2(u.car.position.x, u.car.position.z, x, z) < SEE_R * SEE_R) return true;
    }
    if (this.patrol && !this.patrol.car.destroyed
      && this.dist2(this.patrol.car.position.x, this.patrol.car.position.z, x, z) < SEE_R * SEE_R) return true;
    return false;
  }

  private pickPaint(v: Vehicle): number {
    let cur = 0;
    try { cur = v.bodyMat?.color?.getHex?.() ?? 0; } catch { cur = 0; }
    const pool = PAINTS.filter((c) => Math.abs(c - cur) > 0x202020);
    return pool[Math.floor(Math.random() * pool.length)] ?? PAINTS[0];
  }

  private respray(v: Vehicle, paint: number): void {
    let done = false;
    const shop = this.game.feature('ModShop') as any;
    if (shop && typeof shop.respray === 'function') {
      try { shop.respray(v, paint); done = true; } catch { done = false; }
    }
    if (!done && !v.spec.fixedPaint) {
      try { v.bodyMat.color.setHex(paint); } catch { /* paint material swapped mid-load */ }
    }
    v.userData.ghostResprayed = this.game.time;
    v.userData.ghostResprayPaint = paint;
  }

  private start(): void {
    if (this.active || this.game.dead || this.game.time < this.cooldownUntil) return;
    const w = this.wanted();
    if (!w || w.level <= 0) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || v.driver !== 'player') return;
    if (this.dist2(v.position.x, v.position.z, AX, AZ) > OFFER_R * OFFER_R) return;
    this.active = true; this.index = 0; this.timeLeft = RUN_S; this.enteredSeen = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'ghost-respray-run', text: `Respray 4 booths in ${RUN_S / 60} minutes - shed heat at each` });
    this.game.hud.toast('GHOST RESPRAY RUN', `4 booths - ${PAY.petty} dollars and -50 heat each - finish ${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55, position: v.position });
  }

  private spawnPatrol(): void {
    if (this.patrol) return;
    const pp = this.game.player.position;
    const car = this.game.spawnVehicle('police', new THREE.Vector3(pp.x + 90, 0.9, pp.z), Math.PI / 2);
    if (!car) return;
    car.driver = 'ai'; car.siren = true;
    const driver = new Driver(car);
    driver.lane = 2.2; driver.cruise = 26; driver.aggression = 0.3;
    this.patrol = { car, driver };
    this.game.hud.toast('PATROL CONVERGING', 'A cop car is coming for you - keep moving booth to booth');
  }

  private completeBooth(): void {
    const b = BOOTHS[this.index];
    const v = this.game.player.vehicle;
    if (v && !v.destroyed && v.driver === 'player') {
      const paint = this.pickPaint(v);
      this.respray(v, paint);
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'ghost respray booth' });
      this.wanted()?.addHeat(-50);
      this.game.hud.toast(`RESPRAYED ${this.index + 1}/4`, `${b.name} - new paint, +${PAY.petty} dollars, -50 heat`);
    } else {
      this.game.hud.toast(`BOOTH ${this.index + 1}/4`, `${b.name} - resprayed`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: v?.position });
    this.index++;
    this.enteredSeen = false;
    if (this.index === 2) this.spawnPatrol();
    if (this.index >= BOOTHS.length) this.end(true, 'done');
  }

  private failBooth(): void {
    const b = BOOTHS[this.index];
    this.game.hud.toast(`BOOTH ${this.index + 1}/4 FAILED`, `${b.name} - a unit saw you enter`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/negative_001.ogg', { volume: 0.55, position: this.game.player.position });
    this.index++;
    this.enteredSeen = false;
    if (this.index === 2) this.spawnPatrol();
    if (this.index >= BOOTHS.length) this.end(false, 'spotted');
  }

  private end(ok: boolean, why: string): void {
    if (!this.active) return;
    this.active = false;
    this.clearPatrol();
    this.cooldownUntil = this.game.time + 20;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'ghost respray run finish' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'ghost-respray-run', text: `All 4 booths resprayed - +${PAY.job} dollars` });
      this.game.hud.toast('GHOST RESPRAY RUN DONE', `New paint, no stars - +${PAY.job} dollars`);
    } else if (why === 'timeout') {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ghost-respray-run' });
      this.game.hud.toast('GHOST RESPRAY RUN', 'Out of time - the booths close');
    } else if (why === 'spotted') {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ghost-respray-run' });
      this.game.hud.toast('GHOST RESPRAY RUN', 'Too many booths spotted - run over');
    } else {
      this.setHud('');
    }
    this.setHud('');
  }

  private clearPatrol(): void {
    if (!this.patrol) return;
    const c = this.patrol.car;
    this.patrol = null;
    if (!c.destroyed && this.game.player.vehicle !== c) {
      try { this.game.removeVehicle(c); } catch { /* already gone */ }
    }
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number): void {
    const cam = this.game.gfx.camera.position;
    const nearCam = this.dist2(cam.x, cam.z, AX, AZ) < 320 * 320;
    this.group.visible = nearCam;
    if (!nearCam && !this.active) { this.setHud(''); this.ring.setVisible(false); this.beam.setVisible(false); return; }

    const w = this.wanted();
    const level = w?.level ?? 0;
    const v = this.game.player.vehicle;
    const interact = (this.game as any).interact as { offer?: (o: any) => void } | undefined;

    if (!this.active) {
      const eligible = !!v && !v.destroyed && !this.game.dead && v.driver === 'player' && level > 0
        && this.game.time >= this.cooldownUntil
        && this.dist2(v.position.x, v.position.z, AX, AZ) < OFFER_R * OFFER_R;
      if (eligible) {
        this.ring.set(AX, 0.06, AZ, 3 + Math.sin(this.game.time * 5) * 0.3);
        this.ring.setColor(level >= 3 ? 0xff5a3c : 0x22d3ee);
        this.ring.setVisible(true);
        this.beam.setTRS(AX, 0, AZ, 1.4, 24, 1.4);
        this.beam.setVisible(true);
        if (interact?.offer && Math.abs(v.speed) <= 3) {
          interact.offer({
            id: 'ghost-respray-start', x: AX, y: 1.3, z: AZ, r: OFFER_R, priority: 6,
            vehicleOk: true, label: `Ghost respray run - 4 booths, finish ${PAY.job} dollars`,
            act: () => this.start(),
          });
        }
        this.setHud(`WANTED ${level} - ghost booth ready - stop to start the run`);
      } else {
        this.ring.setVisible(false); this.beam.setVisible(false); this.setHud('');
      }
      if (level > 0 && nearCam && this.game.time >= this.cooldownUntil) this.game.frameBlips.push(this.blip);
      return;
    }

    // Active run: one blip on the current booth.
    const b = BOOTHS[this.index];
    this.blip.x = b.x; this.blip.z = b.z;
    if (nearCam || this.dist2(cam.x, cam.z, b.x, b.z) < 320 * 320) this.game.frameBlips.push(this.blip);
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'timeout'); return; }
    if (!v || v.destroyed || this.game.dead || v.driver !== 'player') { this.end(false, 'busted'); return; }

    this.ring.set(b.x, 0.06, b.z, 3 + Math.sin(this.game.time * 6) * 0.35);
    this.ring.setColor(this.timeLeft < 30 ? 0xff2233 : 0x22d3ee);
    this.ring.setVisible(true);
    this.beam.setTRS(b.x, 0, b.z, 1.4, 24, 1.4);
    this.beam.setVisible(true);

    const atBooth = this.dist2(v.position.x, v.position.z, b.x, b.z) < OFFER_R * OFFER_R;
    if (atBooth && !this.enteredSeen) {
      this.enteredSeen = true;
      if (this.seenNear(v.position.x, v.position.z)) { this.failBooth(); return; }
    }
    if (atBooth) {
      const mins = Math.floor(this.timeLeft / 60), secs = Math.ceil(this.timeLeft % 60);
      this.setHud(`RESPRAY ${this.index + 1}/4 ${b.name} - hold 1.5 s - ${mins}:${String(secs).padStart(2, '0')} left`);
      if (interact?.offer) {
        if (Math.abs(v.speed) <= 3) {
          interact.offer({
            id: 'ghost-respray-booth', x: b.x, y: 1.3, z: b.z, r: OFFER_R, priority: 7,
            hold: HOLD_S, vehicleOk: true,
            label: `Respray at ${b.name} ${this.index + 1}/4 - +${PAY.petty} dollars, -50 heat`,
            act: () => this.completeBooth(),
          });
        } else {
          this.setHud(`RESPRAY ${this.index + 1}/4 ${b.name} - stop under 3 m/s to work`);
        }
      }
    } else {
      const mins = Math.floor(this.timeLeft / 60), secs = Math.ceil(this.timeLeft % 60);
      this.setHud(`RESPRAY ${this.index + 1}/4 - drive to ${b.name} - ${mins}:${String(secs).padStart(2, '0')} left`);
    }
  }

  fixedUpdate(dt: number): void {
    if (!this.active || !this.patrol || this.disposed) return;
    const c = this.patrol.car;
    if (c.destroyed || this.game.player.vehicle === c) return;
    this.patrol.driver.goal = this.game.player.position;
    this.patrol.driver.cruise = 26;
    this.patrol.driver.update(dt, this.game.vehicles);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      booth: this.active ? this.index + 1 : 0,
      timeLeft: this.active ? Math.max(0, Math.ceil(this.timeLeft)) : 0,
      patrol: !!this.patrol,
      wanted: this.wanted()?.level ?? 0,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.active = false;
    this.clearPatrol();
    this.ring?.remove();
    this.beam?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).ghostResprayRun;
  }
}
