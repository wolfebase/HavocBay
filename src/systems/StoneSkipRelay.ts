/**
 * S3984 - Isla Stone Skip Relay, the slick rebuild.
 * On the Isla Fortuna water edge at (-80, 1920), ground y 1.9, dry sand west
 * of about x -78, open water to the east. The fun is: the slick is the skip -
 * a stone only skips while the surface slicks after a wave, so you throw on
 * the slick, not on a count. A coral launch front with a turquoise SKIP sign
 * and one ring mark the dry front; a slick strip of discs sweeps east across
 * the water on a 14 s wave cycle and a lamp head pulses on the same unique
 * emissive material. One offer at the front costs PAY.petty and starts a
 * 120-second relay: tap to throw only while the water slicks. A rough-water
 * throw (no slick) sinks flat and costs 10 s. Six slick skips bank PAY.job.
 * Perf: one merged front, one stone, one SharedInst slick batch, one ring,
 * one parked car, six PropKit props in the run group, skip loops over 300 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = -80, CZ = 1920;
const GY = 1.9;             // flat dry-sand height at the front
const NEAR = 300;
const RUN_SECONDS = 120;
const NEED_SKIPS = 6;
const PENALTY = 10;
const SLICK_PERIOD = 14;    // wave cycle, seconds
const SLICK_WINDOW = 5;     // first 5 s of each cycle the water slicks
const WATER_X = -78;        // water starts east of this line
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry { return g.index ? g.toNonIndexed() : g; }
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z); p.push(tint(flat(g), hex));
}

export class StoneSkipRelay implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private static slickMat: THREE.MeshStandardMaterial | null = null;
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private restRing: ReturnType<typeof inst.add> | null = null;
  private slick: InstBatch | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private flying = false;
  private skips = 0;
  private timeLeft = 0;
  private flightT = 0;
  private bounces = 0;
  private slickT = 0;          // time inside the current wave cycle
  private lastSlickBucket = -1;
  private wins = 0;
  private stone!: THREE.Mesh;
  private stoneGeo: THREE.BufferGeometry | null = null;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 10 };
  private sx = CX; private sy = GY + 0.28; private sz = CZ;
  private vx = 0; private vy = 0; private vz = 0;

  constructor(private game: Game) {
    (game as any).stoneSkipRelay = this;
    this.group.name = 'stone-skip-relay';
    this.runGroup.name = 'stone-skip-relay-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.buildStone();
    this.buildSlick(); // car only while a run is live (spawnCar, in start())
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9df3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
    this.syncStone();
  }

  /** Dry-sand height: city height where it answers, else the flat 1.9 m. */
  private ground(x: number, z: number): number {
    try { const h = this.game.city?.heightAt(x, z); if (Number.isFinite(h)) return h; } catch { /* fall through */ }
    return GY;
  }
  /** Surface the stone hits: water level in the sea, else ground. */
  private surface(x: number, z: number): number {
    if (x > WATER_X) {
      try { const w = this.game.city?.waterLevel(x, z); if (typeof w === 'number' && Number.isFinite(w)) return w; } catch { /* fall through */ }
      return GY - 0.3;
    }
    return this.ground(x, z);
  }

  private build() {
    // At rest: only the SKIP sign (5 m north of the ring, 2 m+ free to walk)
    // and one ring (radius 1.5 m) on the dry sand.
    props.add(this.group, 'sign', { x: CX, y: this.ground(CX, CZ), z: CZ - 5, rotY: Math.PI, text: 'SKIP', color: 0x35e0ff });
    this.restRing = inst.add('ring', { x: CX, y: this.ground(CX, CZ) + 0.06, z: CZ, scale: 1.5, color: 0x35e0ff, owner: this.group });
    // Coral launch front (live only): one merged mesh (vertex colours, one shared material).
    const gy = this.ground(CX, CZ);
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.BoxGeometry(11, 0.5, 14), 0xff7a66, CX - 4, gy + 0.25, CZ);            // base slab
    part(p, new THREE.BoxGeometry(6, 0.6, 8), 0xff9a7a, CX - 2.5, gy + 0.8, CZ);               // launch step
    part(p, new THREE.BoxGeometry(11, 0.35, 0.5), 0x35e0ff, CX - 4, gy + 0.55, CZ - 7);         // turquoise trim
    part(p, new THREE.BoxGeometry(11, 0.35, 0.5), 0x35e0ff, CX - 4, gy + 0.55, CZ + 7);
    for (const dz of [-6, 6]) for (const dx of [-8.5, 0.5]) {
      part(p, new THREE.BoxGeometry(0.5, 3.4, 0.5), 0xd8563f, CX + dx, gy + 2.2, CZ + dz);
    }
    part(p, new THREE.BoxGeometry(10, 0.45, 12.5), 0xff6a52, CX - 4, gy + 4.1, CZ);             // roof beam
    part(p, new THREE.BoxGeometry(10.4, 0.3, 0.4), 0x35e0ff, CX - 4, gy + 3.6, CZ - 6.2);
    part(p, new THREE.CylinderGeometry(0.09, 0.09, 4.2, 8), 0x8a5a3a, CX - 8, gy + 2.1, CZ - 4.5); // lamp pole
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    // Skip lamp head: pulses with the slick on the shared unique emissive material.
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.32, 12, 10), this.slickMaterial());
    head.position.set(CX - 8, gy + 4.35, CZ - 4.5);
    head.castShadow = false;
    this.runGroup.add(head);
    // Run dressing only: six PropKit props, on dry sand west of the waterline.
    props.add(this.runGroup, 'stall', { x: CX - 8, y: this.ground(CX - 8, CZ - 4), z: CZ - 4, rotY: Math.PI / 2, text: 'SLICK SKIP', color: 0x35e0ff });
    props.add(this.runGroup, 'lamp', { x: CX - 7, y: this.ground(CX - 7, CZ + 5), z: CZ + 5, color: 0x35e0ff });
    props.add(this.runGroup, 'floodlight', { x: CX - 6, y: this.ground(CX - 6, CZ + 6.5), z: CZ + 6.5, rotY: Math.PI, color: 0x35e0ff });
    props.add(this.runGroup, 'desk', { x: CX - 10, y: this.ground(CX - 10, CZ + 1), z: CZ + 1, rotY: Math.PI / 2, text: 'SKIP', color: 0x35e0ff });
    props.add(this.runGroup, 'cones', { x: CX - 3, y: this.ground(CX - 3, CZ - 5), z: CZ - 5, rotY: Math.PI / 2, color: 0xff7a3a });
  }

  private slickMaterial(): THREE.MeshStandardMaterial {
    if (!StoneSkipRelay.slickMat) {
      const m = mats.unique({ color: 0xffffff, emissive: 0x35e0ff, emissiveIntensity: 0.4, roughness: 0.3, transparent: true, opacity: 0.6, side: THREE.DoubleSide, depthWrite: false });
      StoneSkipRelay.slickMat = m;
      if (!inst.hasKind('skip-slick')) {
        const disc = new THREE.CircleGeometry(1, 32); disc.rotateX(-Math.PI / 2);
        (disc.userData as any).shared = true;
        inst.defineKind('skip-slick', disc, m, 4);
      }
    }
    return StoneSkipRelay.slickMat;
  }

  private buildSlick() {
    // One SharedInst batch: 15 discs in 3 rows sweeping east across the water.
    this.slick = inst.batch('skip-slick', 15, { owner: this.group, base: new THREE.Matrix4().makeScale(3.4, 1, 3.4), color: 0x35e0ff });
    this.placeSlick(0, false);
    this.slick.visible = false; // slick discs only while a run is live
  }

  private placeSlick(phase: number, slick: boolean) {
    if (!this.slick) return;
    const drift = (phase / SLICK_PERIOD) * 7; // wave front sweeps east, then resets
    const y = GY - 0.18;
    let i = 0;
    for (let r = 0; r < 3; r++) {
      for (let k = 0; k < 5; k++, i++) {
        _m.makeTranslation(-76 + k * 5.5 + drift, y, CZ - 5 + r * 5);
        this.slick.setMatrixAt(i, _m);
        this.slick.setColorAt(i, _c.set(slick ? 0xbfffff : 0x2a7a88));
      }
    }
  }

  private buildStone() {
    this.stoneGeo = new THREE.DodecahedronGeometry(0.28, 0);
    this.stone = new THREE.Mesh(this.stoneGeo, mats.std({ color: 0x7d7a74, roughness: 0.9 }));
    this.stone.castShadow = false;
    this.runGroup.add(this.stone);
  }

  private spawnCar() {
    try {
      const kind = 'sedan';
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 13, this.ground(CX - 13, CZ + 8) + 0.9, CZ + 8), Math.PI / 2, 0x35e0ff);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private syncStone() { this.stone.position.set(this.sx, this.sy, this.sz); }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }
  private toast(big: string, small = '') {
    try { this.game.hud?.toast(big, small, 3); } catch { /* hud optional */ }
  }
  private snd(file: string, vol = 0.6) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: vol, position: new THREE.Vector3(this.sx, this.sy + 1, this.sz) }); } catch { /* audio optional */ }
  }
  get slickNow(): boolean { return this.slickT < SLICK_WINDOW; }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'stone skip relay entry')) { this.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    this.active = true;
    this.runGroup.visible = true;
    if (this.slick) this.slick.visible = true;
    if (!this.car || this.car.destroyed) this.spawnCar();
    this.flying = false;
    this.skips = 0;
    this.timeLeft = RUN_SECONDS;
    this.sx = CX; this.sy = this.ground(CX, CZ) + 0.28; this.sz = CZ;
    this.syncStone();
    this.toast('SLICK SKIP RELAY', `Throw only while the water slicks - 6 skips pay ${PAY.job} dollars`);
    this.snd('click_001.ogg', 0.5);
  }

  private throwStone() {
    if (!this.active || this.flying) return;
    const p = this.game.player?.position;
    if (!p || this.game.player?.vehicle || this.game.dead) return;
    const slick = this.slickNow;
    this.wasSlickThrow = slick;
    const facing = this.game.player?.facing ?? Math.PI / 2;
    const dirZ = Math.cos(facing) * 0.3;
    const len = Math.hypot(1, dirZ) || 1;
    if (slick) {
      const speed = 12.5, rad = 32 * Math.PI / 180;
      this.vx = speed * Math.cos(rad) / len;
      this.vz = dirZ * speed * Math.cos(rad) / len;
      this.vy = speed * Math.sin(rad);
    } else {
      const speed = 10, rad = 12 * Math.PI / 180;
      this.vx = speed * Math.cos(rad) / len;
      this.vz = dirZ * speed * Math.cos(rad) / len;
      this.vy = speed * Math.sin(rad);
    }
    this.sx = CX; this.sz = CZ; this.sy = this.ground(CX, CZ) + 1.4;
    this.flying = true; this.bounces = 0; this.flightT = 0;
    this.syncStone();
    this.snd(slick ? 'whoosh_001.ogg' : 'click_002.ogg', 0.6);
  }

  private settle() {
    this.flying = false;
    this.sy = this.surface(this.sx, this.sz) + 0.28;
    this.syncStone();
  }

  private firstBounce() {
    if (this.bounces === 0 && this.sx <= WATER_X) { // thrown short, still on sand: sink flat
      this.settle();
      this.timeLeft -= PENALTY;
      this.toast('ROUGH WATER', `-${PENALTY}s - wait for the slick, then throw`);
      this.snd('back_001.ogg', 0.6);
      return;
    }
    if (this.bounces === 0 && !this.wasSlickThrow) {
      this.settle();
      this.timeLeft -= PENALTY;
      this.toast('ROUGH WATER', `-${PENALTY}s - that throw was not on the slick`);
      this.snd('back_001.ogg', 0.6);
      return;
    }
    const wet = (this.game as any).weather?.wet ?? 0;
    this.vy = -this.vy * (wet > 0.4 ? 0.33 : 0.45);
    this.vx *= 0.85; this.vz *= 0.85;
    this.bounces = 1;
    this.sy = this.surface(this.sx, this.sz) + 0.3;
    this.syncStone();
    this.snd('bong_001.ogg', 0.7);
  }

  private wasSlickThrow = false;

  private secondLanding() {
    this.settle();
    if (this.sx > WATER_X && this.sx <= -42) {
      this.skips++;
      this.toast(`SLICK SKIP ${this.skips}/${NEED_SKIPS}`, 'The stone skips on the slick - throw again when it slicks');
      this.snd('click_003.ogg', 0.6);
      if (this.skips >= NEED_SKIPS) {
        this.wins++;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'stone skip relay' });
        this.toast('RELAY BANKED', `+${PAY.job} dollars`);
        this.finishRun();
      }
    } else {
      this.timeLeft -= PENALTY;
      this.toast('SKIP MISSED', `-${PENALTY}s - only reached ${Math.round(this.sx)} m`);
      this.snd('back_002.ogg', 0.6);
    }
  }

  private stepFlight(d: number) {
    this.flightT += d;
    const wind = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    if (wind) { this.vx += wind.x * 0.15 * d; this.vz += wind.z * 0.3 * d; }
    this.vy -= 9.8 * d;
    this.sx += this.vx * d; this.sz += this.vz * d; this.sy += this.vy * d;
    this.stone.rotation.x += d * 9; this.stone.rotation.z += d * 6;
    const gy = this.surface(this.sx, this.sz) + 0.28;
    if (this.sy <= gy && this.vy < 0) {
      if (this.bounces === 0) this.firstBounce();
      else this.secondLanding();
    }
    if (this.flying && this.flightT > 6) { this.sy = gy; this.secondLanding(); }
    this.syncStone();
  }

  update(dt: number) {
    const cam = this.game.gfx?.camera?.position;
    if (!cam) return;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    if (this.group.visible !== near) this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    if (this.active) {
      // Wave cycle only while a run is live: slick, sweep, reset.
      this.slickT += d;
      if (this.slickT >= SLICK_PERIOD) this.slickT -= SLICK_PERIOD;
      const bucket = Math.floor(this.slickT * 10);
      if (bucket !== this.lastSlickBucket) {
        this.lastSlickBucket = bucket;
        this.placeSlick(this.slickT, this.slickNow);
        const m = StoneSkipRelay.slickMat;
        if (m) m.emissiveIntensity = this.slickNow ? 1.8 + 0.5 * Math.sin(this.slickT * 9) : 0.3;
      }
    }
    this.game.frameBlips.push(this.blip);
    const p = this.game.player?.position;
    const atFront = !!p && !this.game.player?.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) {
        this.timeLeft = 0;
        this.toast('TIME UP', `You made ${this.skips}/${NEED_SKIPS} slick skips`);
        this.finishRun();
      }
      if (this.flying) this.stepFlight(d); else this.syncStone();
      this.setHud(`SLICK SKIP ${this.skips}/${NEED_SKIPS} - ${Math.ceil(this.timeLeft)}s - ${this.slickNow ? 'SLICK - THROW!' : 'wait for slick'}`);
      if (atFront && !this.flying) {
        (this.game as any).interact?.offer({
          id: 'stone-skip-relay-throw', x: CX, y: this.ground(CX, CZ) + 1, z: CZ, r: 6, priority: 4,
          label: this.slickNow ? 'THROW - the water slicks!' : 'Throw (rough water -10s, wait for the slick)',
          act: () => this.throwStone(),
        });
      }
      return;
    }
    this.runGroup.visible = false;
    this.setHud(atFront ? `SLICK SKIP - ${PAY.petty} entry, 6 skips pay ${PAY.job}` : '');
    if (atFront) {
      (this.game as any).interact?.offer({
        id: 'stone-skip-relay-start', x: CX, y: this.ground(CX, CZ) + 1, z: CZ, r: 6, priority: 4,
        label: `Start Slick Skip - ${PAY.petty} dollars, 6 skips pay ${PAY.job} dollars`,
        act: () => this.start(),
      });
    }
  }

  busy(): boolean { return this.active; }
  startRelay() { this.start(); }

  private finishRun() {
    this.active = false;
    this.flying = false;
    this.runGroup.visible = false;
    if (this.slick) this.slick.visible = false;
    if (this.car && !this.car.destroyed) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.syncStone();
    this.setHud('');
  }

  stop() {
    if (!this.active && !this.flying) return;
    this.finishRun();
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      slick: this.slickNow, skips: this.skips, timeLeft: Math.ceil(this.timeLeft),
      flying: this.flying, stoneX: Math.round(this.sx), wins: this.wins,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    if (this.car && !this.car.destroyed) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.slick?.dispose(); this.slick = null;
    this.restRing?.remove(); this.restRing = null;
    this.hud?.remove();
    delete (this.game as any).stoneSkipRelay;
  }
}
