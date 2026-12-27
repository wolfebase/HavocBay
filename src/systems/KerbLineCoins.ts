import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -82, CZ = 140;              // road centre (x = -82 is a road); stall 24 m north of the z = 164 crossing, on the sidewalk
const KERB_X = -73;                    // kerb line: 9 m east of the road centre
const SIDE_X = -71;                    // sidewalk, 11 m off the road centre
const NEAR = 300;
const COIN_N = 24;
// coins and kerb strip run beside the two blocks (z 95.5..150.5 and 177.5..232.5), never across the z = 82, 164, 246 crossings
const RUNS = [95.5, 177.5], RUN_LEN = 55;
const coinZ = (i: number) => RUNS[i < COIN_N / 2 ? 0 : 1] + (i % (COIN_N / 2)) * 5;
const ON_TOL = 0.6;                    // metres from the kerb line that counts as on the line
const OFF_GRACE = 2;                   // seconds off the line before the chain drops
const RUN_LIMIT = 180;
const GIG_AT = 12, JOB_AT = 8;
const HOP_SPEED = 8;                   // lateral speed (m/s) that counts as a kerb hop
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class KerbLineCoins implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: SIDE_X, z: CZ, color: '#ffd23f', size: 9 };
  private coins: InstBatch | null = null;
  private kerbMarks: InstBatch | null = null;
  private startRing: InstHandle | null = null;
  private displayCar: Vehicle | null = null;
  private fallback: THREE.Group | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private active = false;
  private chain = 0;
  private best = 0;
  private collected: boolean[] = [];
  private got = 0;
  private onLine = false;
  private offT = 0;
  private timeLeft = RUN_LIMIT;
  private checkAcc = 0;
  private hopCd = 0;
  private coinPulse = 0;

  constructor(private game: Game) {
    (game as any).kerbLineCoins = this;
    this.group.name = 'kerb-line-coins';
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < COIN_N; i++) this.collected.push(false);
    this.build();
    this.spawnDisplayCar();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'kerb-line', name: 'KERB LINE', glyph: 'K', bg: '#8a6d00',
        rows: () => [{
          t: 'Kerb-Line Coins', s: this.active ? `Chain ${this.chain}/${GIG_AT} - ${Math.ceil(this.timeLeft)}s` : `11:00-19:00 - ${GIG_AT} in one chain pays ${PAY.gig} dollars`,
          c: '#ffd23f', act: () => { if (!this.active) this.start(); },
        }],
      });
    } catch { /* phone optional */ }
  }

  private hour(): number {
    const h = this.game.gfx.timeOfDay;
    return typeof h === 'number' && isFinite(h) ? h : 14;
  }
  private open(): boolean { return this.hour() >= 11 && this.hour() < 19; }
  busy(): boolean { return this.active; }

  private build() {
    props.add(this.group, 'stall', { x: SIDE_X, z: CZ, rotY: -Math.PI / 2, text: 'KERB COINS', color: 0xffd23f });
    props.add(this.group, 'neon', { x: SIDE_X, y: 4.2, z: CZ - 4, rotY: -Math.PI / 2, text: 'KERB', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: SIDE_X - 1, z: CZ - 12, color: 0xffe9a0 });
    props.add(this.group, 'lamp', { x: SIDE_X - 1, z: CZ + 12, color: 0xffe9a0 });
    props.add(this.group, 'crates', { x: SIDE_X + 1.5, z: CZ + 7, color: 0xb08a4f });
    props.add(this.group, 'bench', { x: SIDE_X, z: CZ - 8, rotY: -Math.PI / 2 });
    props.add(this.group, 'cones', { x: SIDE_X + 0.5, z: CZ + 14, rotY: Math.PI / 2, color: 0xff7722 });
    this.startRing = inst.add('ring', { x: SIDE_X, y: 0.06, z: CZ, scale: 2.6, color: 0xffd23f, owner: this.group });

    // Kerb strip: one merged thin line beside each block, so the edge reads from the road.
    const strips = RUNS.map((z0) => new THREE.BoxGeometry(0.32, 0.14, RUN_LEN).toNonIndexed().translate(KERB_X, 0.07, z0 + RUN_LEN / 2));
    const geo = mergeGeometries(strips, false);
    strips.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0xd8d2c0, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }

    // Line markers: a ringThin every coin, so the player can aim for the edge.
    this.kerbMarks = inst.batch('ringThin', COIN_N, { owner: this.group, base: new THREE.Matrix4().makeScale(1.35, 1.35, 1.35), color: 0xffd23f });
    for (let i = 0; i < COIN_N; i++) {
      _m.makeTranslation(KERB_X, 0.06, coinZ(i));
      this.kerbMarks.setMatrixAt(i, _m);
      this.kerbMarks.setColorAt(i, _c.setHex(0xffd23f));
    }
    // One coin batch (R3): gold orbs hovering on the kerb line.
    this.coins = inst.batch('orb', COIN_N, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.55, 0.55), color: 0xffd23f });
    this.layoutCoins();
  }

  private layoutCoins() {
    if (!this.coins) return;
    for (let i = 0; i < COIN_N; i++) {
      _m.makeTranslation(KERB_X, 0.9, coinZ(i));
      this.coins.setMatrixAt(i, _m);
      this.coins.setColorAt(i, _c.setHex(0xffd23f));
      this.coins.handles[i]?.setVisible(!this.collected[i]);
    }
  }

  private trySpawn(kind: string, x: number, z: number, color: number): Vehicle | null {
    try {
      const spawn = (this.game as any).spawnVehicle;
      if (typeof spawn !== 'function') return null;
      const k = kind in VEHICLE_SPECS ? kind : 'sedan';
      const v = spawn.call(this.game, k, new THREE.Vector3(x, 0.9, z), -Math.PI / 2, color) as Vehicle | null;
      if (v) { v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0; }
      return v ?? null;
    } catch { return null; }
  }

  private spawnDisplayCar() {
    this.displayCar = this.trySpawn('sports', SIDE_X - 1, CZ - 15, 0xd8a020);
    if (!this.displayCar) this.buildFallbackCar(SIDE_X - 1, CZ - 15);
  }

  private buildFallbackCar(x: number, z: number) {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(2, 0.7, 4.6).toNonIndexed(); body.translate(0, 0.75, 0); parts.push(body);
    const cabin = new THREE.BoxGeometry(1.7, 0.65, 2.2).toNonIndexed(); cabin.translate(0, 1.35, -0.3); parts.push(cabin);
    const geo = mergeGeometries(parts, false);
    if (!geo) return;
    parts.forEach((g) => g.dispose());
    this.myGeos.push(geo);
    const g = new THREE.Group();
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0xd8a020, roughness: 0.4, metalness: 0.5 }));
    mesh.castShadow = false;
    const lampGeo = new THREE.BoxGeometry(1.8, 0.18, 0.1); this.myGeos.push(lampGeo);
    const lampMat = mats.uniqueBasic({ color: 0xfff2bb }); this.myMats.push(lampMat);
    const lamp = new THREE.Mesh(lampGeo, lampMat); lamp.position.set(0, 0.85, 2.35);
    g.add(mesh, lamp);
    g.position.set(x, 0, z); g.rotation.y = -Math.PI / 2;
    this.group.add(g);
    this.fallback = g;
  }

  start() {
    if (this.disposed || this.active) return;
    if (!this.open()) { this.game.hud.toast('CLOSED', 'Kerb-Line Coins runs 11:00-19:00'); return; }
    this.active = true;
    this.chain = 0; this.best = 0; this.got = 0;
    this.onLine = false; this.offT = 0; this.timeLeft = RUN_LIMIT;
    this.checkAcc = 0; this.hopCd = 0;
    for (let i = 0; i < COIN_N; i++) this.collected[i] = false;
    this.layoutCoins();
    this.game.bus.emit('mission', { kind: 'start', id: 'kerb-line-coins', text: 'Thread the kerb line - 12 coins in one chain' });
    this.game.hud.toast('KERB LINE', `Drive within ${ON_TOL} m of the kerb edge - ${GIG_AT} coins in one chain pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
  }

  stop() { if (this.active) this.endRun(false, false); }

  private bankEarly() {
    if (!this.active || this.chain < JOB_AT) return;
    this.endRun(false, true);
  }

  private endRun(won: boolean, banked: boolean) {
    if (!this.active) return;
    this.active = false;
    this.onLine = false;
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'kerb line gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'kerb-line-coins' });
      this.game.hud.toast('GIG BANKED', `${GIG_AT} kerb coins in one chain - +${PAY.gig} dollars`);
    } else if (banked) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'kerb line job' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'kerb-line-coins' });
      this.game.hud.toast('JOB BANKED', `${this.chain} kerb coins - +${PAY.job} dollars`);
    } else if (this.chain >= JOB_AT) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'kerb line job' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'kerb-line-coins' });
      this.game.hud.toast('JOB BANKED', `${this.chain} kerb coins before time ran out - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'kerb-line-coins' });
      this.game.hud.toast('KERB RUN OVER', `Best chain ${this.best} of ${GIG_AT} - thread the edge, do not cut corners`);
    }
    this.setHud('');
  }

  private kerbCheck() {
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) { this.onLine = false; this.offT += 0.1; this.breakChain(); return; }
    const was = this.onLine;
    this.onLine = Math.abs(v.position.x - KERB_X) <= ON_TOL && Math.abs(v.speed) > 1.5;
    if (this.onLine) {
      this.offT = 0;
      if (!was) this.game.hud.toast('ON THE KERB', 'Thread the edge - leave it for over 2s and the chain drops');
      // Kerb hop: sideways speed over the threshold while on the edge costs 10 s.
      if (this.hopCd <= 0) {
        try {
          const lv = v.body.linvel();
          if (Math.abs(lv.x) > HOP_SPEED) {
            this.hopCd = 2.5;
            this.timeLeft = Math.max(0, this.timeLeft - 10);
            try { this.game.wanted.addHeat(10); } catch { /* wanted missing */ }
            this.game.hud.toast('KERB HOP!', 'Too sideways on the edge - -10s, +10 heat');
          }
        } catch { /* body gone */ }
      }
      this.collectNear(v);
    } else {
      this.offT += 0.1;
      this.breakChain();
    }
  }

  private breakChain() {
    if (this.offT > OFF_GRACE && this.chain > 0) {
      this.chain = 0;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('CHAIN BROKEN', 'Off the kerb for over 2s - chain drops, -10s');
    }
  }

  private collectNear(v: Vehicle) {
    for (let i = 0; i < COIN_N; i++) {
      if (this.collected[i]) continue;
      if (Math.abs(v.position.z - (coinZ(i))) > 2.4) continue;
      this.collected[i] = true;
      this.got++;
      this.chain++;
      this.best = Math.max(this.best, this.chain);
      this.coinPulse = 0.35;
      this.coins?.handles[i]?.setVisible(false);
      this.game.hud.toast(`KERB COIN ${this.chain}/${GIG_AT}`, this.chain >= JOB_AT ? `${JOB_AT}+ in a chain: bank at the stall or finish for the gig` : 'Stay on the edge to keep the chain');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55 }); } catch { /* no audio */ }
      if (this.chain >= GIG_AT) { this.endRun(true, false); return; }
      return;
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private ensureHud() {
    if (this.hud) return;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      this.group.visible = false;
      this.setHud('');
      return;
    }
    this.group.visible = true;
    this.ensureHud();
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const nearStall = (p.x - SIDE_X) * (p.x - SIDE_X) + (p.z - CZ) * (p.z - CZ) < 196;

    if (!this.active && !this.game.dead) {
      if (nearStall) {
        (this.game as any).interact?.offer({
          id: 'kerb-line-start', x: SIDE_X, y: 1, z: CZ, r: 14, priority: 3, vehicleOk: true,
          label: this.open() ? `Start Kerb Line - ${GIG_AT} coins in one chain, ${PAY.gig} dollars` : 'Kerb Line - opens 11:00',
          act: () => this.start(),
        });
        this.setHud(this.open() ? `KERB LINE - thread the kerb edge for ${GIG_AT} coins, +${PAY.gig} dollars` : 'KERB LINE - opens 11:00');
      } else if (this.lastHud) this.setHud('');
    } else if (!this.active && this.lastHud) this.setHud('');
    if (!this.active) return;

    if (this.game.dead) { this.endRun(false, false); return; }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.endRun(false, false); return; }
    if (this.hopCd > 0) this.hopCd -= d;
    if (this.coinPulse > 0) this.coinPulse -= d;

    // Bank offer at the stall while a run is live (the one offer, vehicleOk).
    if (nearStall && this.chain >= JOB_AT) {
      (this.game as any).interact?.offer({
        id: 'kerb-line-start', x: SIDE_X, y: 1, z: CZ, r: 14, priority: 3, vehicleOk: true,
        label: `Bank ${this.chain} kerb coins - ${PAY.job} dollars`,
        act: () => this.bankEarly(),
      });
    }

    // Next uncollected coin, for the blip.
    let bx = SIDE_X, bz = CZ;
    for (let i = 0; i < COIN_N; i++) if (!this.collected[i]) { bx = KERB_X; bz = coinZ(i); break; }
    this.blip.x = bx; this.blip.z = bz;
    this.game.frameBlips.push(this.blip);

    // Kerb check at 10 Hz, only in a car.
    if (this.game.player.vehicle && !this.game.player.vehicle.destroyed) {
      this.checkAcc += d;
      if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.kerbCheck(); if (!this.active) return; }
    } else {
      this.onLine = false;
      this.offT += d;
      this.breakChain();
    }
    this.setHud(`KERB ${this.chain}/${GIG_AT} (best ${this.best}) - ${this.onLine ? 'ON THE EDGE' : 'OFF THE LINE'} - ${Math.ceil(this.timeLeft)}s left`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, chain: this.chain, best: this.best,
      collected: this.got, onLine: this.onLine, hour: this.hour(), open: this.open(),
      timeLeft: Math.round(this.timeLeft * 10) / 10,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.displayCar && !this.displayCar.destroyed && this.game.player.vehicle !== this.displayCar) {
      try { (this.game as any).removeVehicle?.(this.displayCar); } catch { /* gone */ }
    }
    this.displayCar = null;
    if (this.fallback) { this.group.remove(this.fallback); this.fallback = null; }
    this.coins?.dispose(); this.coins = null;
    this.kerbMarks?.dispose(); this.kerbMarks = null;
    this.startRing?.remove(); this.startRing = null;
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    for (const m of this.myMats) m.dispose();
    this.myMats.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).kerbLineCoins;
  }
}
