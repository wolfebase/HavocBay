import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 41, CZ = 0;
const NEAR = 320;
const RUN_SECS = 240;
const HOLD_SECS = 1.5;
const BLOCK_SECS = 10;
const RIVAL_PERIOD = 60;
const OPEN_H = 8, CLOSE_H = 20;
const GOLD = 0xffd23f;
const GREEN = 0x3cdc5a;
const RED = 0xff3344;

interface Rank { x: number; z: number; name: string; done: boolean; }

const RANK_DEFS: Array<[number, number, string]> = [
  [41, -28, 'Harbour Rank'],
  [69, -14, 'Kerb Rank'],
  [69, 14, 'Pier Rank'],
  [41, 28, 'Depot Rank'],
];

export class TaxiMeterTurf implements System {
  static anchor = { x: CX, z: 0, r: 70 };
  private group = new THREE.Group();
  private disposed = false;
  private ranks: Rank[] = RANK_DEFS.map(([x, z, name]) => ({ x, z, name, done: false }));
  private run: { t: number; idx: number; rivalClock: number; blockedLeft: number } | null = null;
  private cab: Vehicle | null = null;
  private rival: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private startRing!: InstHandle;
  private targetRing!: InstHandle;
  private beacon!: InstHandle;
  private meters: InstHandle[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private wins = 0;

  constructor(private game: Game) {
    (game as any).taxiMeterTurf = this;
    this.group.name = 'taxi-meter-turf';
    this.game.gfx.scene.add(this.group);
    this.load();
    this.build();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.2, color: GOLD, owner: this.group });
    this.targetRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: GOLD, owner: this.group, visible: false });
    this.beacon = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.4, sy: 26, sz: 1.4, color: GOLD, owner: this.group, visible: false });
    for (const r of this.ranks) {
      this.meters.push(inst.add('orb', { x: r.x, y: 1.35, z: r.z, scale: 0.35, color: GOLD, owner: this.group }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.run) this.endRun(); });
  }

  private load() {
    try { const s = JSON.parse(localStorage.getItem('havocbay-taxi-meter-turf') ?? '{}'); this.wins = Number(s.wins) || 0; } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-taxi-meter-turf', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
  }

  private build() {
    const dark: THREE.BufferGeometry[] = [];
    const yellow: THREE.BufferGeometry[] = [];
    for (const r of this.ranks) {
      const slab = new THREE.BoxGeometry(6.5, 0.25, 6.5).toNonIndexed();
      slab.translate(r.x, 2.7, r.z); dark.push(slab);
      for (const [ox, oz] of [[-3, -3], [3, -3], [-3, 3], [3, 3]] as const) {
        const post = new THREE.BoxGeometry(0.28, 2.7, 0.28).toNonIndexed();
        post.translate(r.x + ox, 1.35, r.z + oz); dark.push(post);
      }
      const meter = new THREE.BoxGeometry(0.7, 1.1, 0.4).toNonIndexed();
      meter.translate(r.x, 1.0, r.z); yellow.push(meter);
      const stripe = new THREE.BoxGeometry(6.6, 0.12, 0.6).toNonIndexed();
      stripe.translate(r.x, 2.45, r.z); yellow.push(stripe);
    }
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const merged = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!merged) return;
      this.myGeos.push(merged);
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    mk(dark, mats.std({ color: 0x2b3238, roughness: 0.85 }));
    mk(yellow, mats.std({ color: 0xffc400, roughness: 0.5, emissive: 0x664d00, emissiveIntensity: 0.6 }));
  }

  private taxiKind(): string { return 'taxi' in VEHICLE_SPECS ? 'taxi' : 'sedan'; }

  private spawnCar(x: number, z: number, yaw: number): Vehicle | null {
    try {
      const v = this.game.spawnVehicle(this.taxiKind(), new THREE.Vector3(x, 0.9, z), yaw);
      v.input.handbrake = true;
      return v;
    } catch { return null; }
  }

  private removeCar(v: Vehicle | null) {
    if (!v || v.destroyed || this.game.player.vehicle === v) return;
    try { this.game.removeVehicle(v); } catch { /* already gone */ }
  }

  private startRun() {
    if (this.run || this.disposed) return;
    for (const r of this.ranks) r.done = false;
    this.run = { t: RUN_SECS, idx: 0, rivalClock: RIVAL_PERIOD, blockedLeft: 0 };
    if (!this.cab || this.cab.destroyed) this.cab = this.spawnCar(CX, CZ + 2, Math.PI / 2);
    this.game.bus.emit('mission', { kind: 'start', id: 'taxi-meter-turf', text: 'Rig 4 taxi meters' });
    this.game.bus.emit('toast', { big: 'TAXI METER TURF', small: `Rig 4 meters in ${RUN_SECS / 60} minutes - hold at each rank - rival driver is coming` });
    this.setHud('');
  }

  private startBlock() {
    if (!this.run) return;
    const r = this.ranks[this.run.idx];
    this.run.blockedLeft = BLOCK_SECS;
    this.run.rivalClock = RIVAL_PERIOD;
    if (!this.rival || this.rival.destroyed) this.rival = this.spawnCar(r.x + 4, r.z + 4, Math.PI * 0.25);
    this.game.bus.emit('toast', { big: 'RIVAL BLOCKING!', small: `${r.name} is blocked for ${BLOCK_SECS} seconds - wait it out` });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4, position: new THREE.Vector3(r.x, 1.5, r.z) }); } catch { /* no audio */ }
  }

  private rigRank() {
    if (!this.run) return;
    const r = this.ranks[this.run.idx];
    if (!r || r.done || this.run.blockedLeft > 0) return;
    r.done = true;
    this.run.idx++;
    const wanted = this.game.wanted?.level ?? 0;
    const pay = wanted > 0 ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `taxi meter: ${r.name}` });
    try { this.game.wanted?.addHeat(15); } catch { /* wanted not ready */ }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.45, position: new THREE.Vector3(r.x, 1.5, r.z) }); } catch { /* no audio */ }
    this.game.bus.emit('toast', { big: `METER RIGGED ${this.run.idx}/4`, small: `+${pay} dollars${wanted > 0 ? ' (wanted bonus +25%)' : ''} - ${r.name}` });
    if (this.run.idx >= this.ranks.length) this.finishRun();
  }

  private finishRun() {
    if (!this.run) return;
    this.run = null;
    this.wins++; this.save();
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'taxi meter turf' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'taxi-meter-turf', text: 'All 4 meters rigged' });
    this.game.bus.emit('toast', { big: 'TAXI TURF YOURS', small: `All 4 ranks rigged - +${PAY.job} dollars banked` });
    this.claimTerritory();
    this.clearCars();
    this.setHud('');
  }

  private endRun() {
    if (!this.run) return;
    this.run = null;
    this.game.bus.emit('mission', { kind: 'fail', id: 'taxi-meter-turf', text: 'Out of time' });
    this.game.bus.emit('toast', { big: 'OUT OF TIME', small: 'The rival crew kept the ranks - try again 08:00-20:00' });
    this.clearCars();
    this.setHud('');
  }

  private clearCars() {
    this.removeCar(this.rival); this.rival = null;
    this.removeCar(this.cab);
    if (this.cab && this.cab.destroyed) this.cab = null;
  }

  private claimTerritory() {
    try {
      const gt: any = this.game.feature('GangTerritories');
      if (!gt) return;
      const terrs: Array<{ key: string; x: number; z: number }> = gt.territories ?? [];
      let best: any = null;
      for (const t of terrs) if (!best || Math.hypot(t.x - CX, t.z - CZ) < Math.hypot(best.x - CX, best.z - CZ)) best = t;
      if (!best) return;
      if (typeof gt.claimTerritory === 'function') gt.claimTerritory(best.key);
      else if (typeof gt.claim === 'function') gt.claim(best.key);
      else if (typeof gt.flip === 'function') { try { gt.flip(best); } catch { gt.owners?.set?.(best.key, 'player'); } }
      else gt.owners?.set?.(best.key, 'player');
      try { if (typeof gt.persist === 'function') gt.persist(); } catch { /* keep playing */ }
      const m = (gt.markers ?? []).find((x: any) => x?.terr?.key === best.key);
      if (m && typeof gt.refreshMarker === 'function') { try { gt.refreshMarker(m); } catch { /* marker stays */ } }
    } catch { /* GangTerritories absent / streamed out: the pay still landed */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private fmt(t: number): string {
    const m = Math.floor(Math.max(0, t) / 60), s = Math.floor(Math.max(0, t) % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const tod = this.game.gfx.timeOfDay;
    const open = tod >= OPEN_H && tod < CLOSE_H;
    if (!open) {
      if (this.run) this.endRun();
      this.startRing.setVisible(false); this.targetRing.setVisible(false); this.beacon.setVisible(false);
      for (const m of this.meters) m.setColor(0x555555);
      this.setHud((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 1600 ? 'TAXI RANKS CLOSED - OPEN 08:00-20:00' : '');
      return;
    }
    if (!this.run) {
      this.targetRing.setVisible(false); this.beacon.setVisible(false);
      for (let i = 0; i < this.meters.length; i++) this.meters[i].setColor(this.ranks[i].done ? GREEN : GOLD);
      this.startRing.setVisible(!this.game.dead);
      this.setHud((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 1600 ? `TAXI METER TURF - 4 ranks, ${RUN_SECS / 60} minutes, ${PAY.job} dollars${this.wins ? ` - won ${this.wins}x` : ''}` : '');
      if (!this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'taxi-meter-turf-start', x: CX, y: 1, z: CZ, r: 6, priority: 4, vehicleOk: true,
          label: `Rig 4 taxi meters - ${RUN_SECS / 60} min - ${PAY.job} dollars${this.wins ? ` (won ${this.wins}x)` : ''}`,
          act: () => this.startRun(),
        });
      }
      return;
    }
    const run = this.run;
    run.t -= dt;
    if (run.t <= 0) { this.endRun(); return; }
    if (run.blockedLeft > 0) {
      run.blockedLeft -= dt;
      if (run.blockedLeft <= 0) { run.blockedLeft = 0; this.removeCar(this.rival); this.rival = null; }
    } else {
      run.rivalClock -= dt;
      if (run.rivalClock <= 0) this.startBlock();
    }
    const r = this.ranks[run.idx];
    if (!r) { this.finishRun(); return; }
    const pulse = 3 + Math.sin(this.game.time * 4) * 0.3;
    this.targetRing.set(r.x, 0.06, r.z, run.blockedLeft > 0 ? pulse + 0.6 : pulse);
    this.targetRing.setColor(run.blockedLeft > 0 ? RED : GOLD);
    this.beacon.setTRS(r.x, 0, r.z, 1.4, 26, 1.4);
    this.beacon.setColor(run.blockedLeft > 0 ? RED : GOLD);
    this.blip.x = r.x; this.blip.z = r.z; this.blip.color = run.blockedLeft > 0 ? '#ff3344' : '#ffd23f';
    this.game.frameBlips.push(this.blip);
    for (let i = 0; i < this.meters.length; i++) {
      this.meters[i].setColor(this.ranks[i].done ? GREEN : i === run.idx ? (run.blockedLeft > 0 ? RED : GOLD) : 0x777777);
    }
    if (run.blockedLeft <= 0 && !this.game.dead && (p.x - r.x) ** 2 + (p.z - r.z) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: `taxi-meter-turf-rig-${run.idx}`, x: r.x, y: 1, z: r.z, r: 6, priority: 6, hold: HOLD_SECS, vehicleOk: true,
        label: `Rig meter ${run.idx + 1}/4 - ${r.name} - hold - +${this.game.wanted?.level ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
        act: () => this.rigRank(),
      });
    }
    const blocked = run.blockedLeft > 0;
    this.setHud(`TAXI TURF ${run.idx}/4 - ${this.fmt(run.t)} LEFT - ${blocked ? `RIVAL BLOCKING ${Math.ceil(run.blockedLeft)}s` : `RIVAL IN ${Math.ceil(run.rivalClock)}s`}`);
  }

  busy(): boolean { return this.run !== null; }

  debug() {
    return {
      active: this.run !== null, visible: this.group.visible,
      rigged: this.ranks.filter((r) => r.done).length, ranks: this.ranks.length,
      timeLeft: this.run ? Math.ceil(this.run.t) : 0,
      blocked: this.run?.blockedLeft ?? 0, rival: !!this.rival, cab: !!this.cab, wins: this.wins,
    };
  }

  dispose() {
    this.disposed = true;
    this.run = null;
    this.removeCar(this.rival); this.rival = null;
    this.removeCar(this.cab); this.cab = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.startRing?.remove(); this.targetRing?.remove(); this.beacon?.remove();
    for (const m of this.meters) m.remove();
    this.meters.length = 0;
    this.hud?.remove();
    delete (this.game as any).taxiMeterTurf;
  }
}
