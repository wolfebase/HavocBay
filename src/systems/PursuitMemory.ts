import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { City } from '../world/City';
import { districtAt } from '../world/Layout';
import type { Vehicle } from '../entities/Vehicle';
import { Driver } from '../ai/Driver';
import { inst, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';

interface MemoryEntry {
  x: number; z: number;
  seenX: number; seenZ: number;
  color: number; kind: string;
  at: number; // in-game hour clock when the escape was logged
  realAt: number; // game.time (real seconds) when logged; -1 = loaded from storage, starts counting on first tick
  strength: number; // 1 = fresh, halved by the phone fade, capped down by the 90 s real-time decay
}

const KEY = 'havocbay-pursuit-memory';
const BURN_COST = 150;
const FADE_COST = 80;
const MAX_ENTRIES = 3;
const DECAY_HOURS = 72; // 3 in-game days (backstop; real-time decay below wins)
const DECAY_REAL_S = 90; // real seconds: a memory and its re-form fade instead of stacking
const BLOCK_LIFE = 90;
const RESPRAY = { x: 88.4, z: 41 };
const SAFE_FALLBACK = { x: -41, z: -41 };

const _goal = new THREE.Vector3();
const _m4 = new THREE.Matrix4();

/**
 * S1165 - Pursuit Memory. Every clean escape (stars fall to 0 while moving) is
 * filed in a persistent ledger. When heat climbs 100+ again, cops pre-seed a
 * roadblock on the road near the remembered escape spot and a patrol car
 * drives out facing the old route. Hold 1.5 s at a safehouse / respray on
 * foot to burn it for 150 dollars, or fade it by half from the phone for 80.
 */
export class PursuitMemory implements System {
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private notice = '';
  private noticeUntil = -1;
  private entries: MemoryEntry[] = [];
  private disposed = false;

  private prevLevel = 0;
  private seenX = 0; private seenZ = 0; private hasSeen = false;
  private seeded = false;
  private blockCars: Vehicle[] = [];
  private blockAge = 0;
  private blockX = 0; private blockZ = 0;
  private cones: InstHandle[] = [];
  private ringSafe: InstHandle;
  private ringRespray: InstHandle;
  private ringVis = false;

  private patrol: Vehicle | null = null;
  private patrolDriver: Driver | null = null;

  private tickAcc = 0;
  private prevTod = -1;
  private dayCount = 0;
  private hourClock = 0;
  private safeX = SAFE_FALLBACK.x; private safeZ = SAFE_FALLBACK.z;
  private safeKey = '';
  private memBlip: Blip = { x: 0, z: 0, color: '#ff4455', size: 10 };
  private blockBlip: Blip = { x: 0, z: 0, color: '#ff9a1f', size: 10 };
  private burnBlip: Blip = { x: 0, z: 0, color: '#3cdc5a', size: 8 };

  constructor(private game: Game) {
    (game as any).pursuitMemory = this;
    this.group.name = 'pursuit-memory';
    this.game.gfx.scene.add(this.group);
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 15px Rajdhani,sans-serif;color:#ff9aa8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;letter-spacing:1px';
      this.game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    for (let i = 0; i < 7; i++) {
      const h = inst.add(prop('cone'), { x: 0, y: 0, z: 0, owner: this.group });
      h.setVisible(false);
      this.cones.push(h);
    }
    this.ringSafe = inst.add('ring', { x: this.safeX, y: 0.05, z: this.safeZ, scale: 3, color: 0x3cdc5a, owner: this.group });
    this.ringRespray = inst.add('ring', { x: RESPRAY.x, y: 0.05, z: RESPRAY.z, scale: 3, color: 0x3cdc5a, owner: this.group });
    this.ringSafe.setVisible(false); this.ringRespray.setVisible(false);
    this.load();
    this.prevTod = this.game.gfx.timeOfDay;
    this.hourClock = this.dayCount * 24 + this.prevTod;
    this.game.bus.on('wantedChanged', (e) => this.onWantedChanged(e.level));
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'pursuit-memory', name: 'COP MEMORY', glyph: 'M', bg: '#5a1420', rows: () => this.rows() });
      } catch { /* phone optional */ }
    }
  }

  private onWantedChanged(level: number): void {
    if (this.disposed || typeof level !== 'number' || !Number.isFinite(level)) return;
    if (level === 0 && this.prevLevel > 0) {
      if (this.isMoving()) this.recordEscape();
      this.seeded = false;
      this.hasSeen = false;
    } else if (level > this.prevLevel && level > 0) {
      this.captureSeen();
    }
    this.prevLevel = level;
  }

  /** Last-known from SearchZone / PursuitTiers when exposed, else the player spot. */
  private captureSeen(): void {
    const lk = (this.game as any).searchZone?.anchor ?? (this.game as any).pursuit?.lastKnown;
    if (lk && typeof lk.x === 'number' && typeof lk.z === 'number' && Number.isFinite(lk.x) && Number.isFinite(lk.z)) {
      this.seenX = lk.x; this.seenZ = lk.z; this.hasSeen = true;
    } else {
      const p = this.game.player.position;
      this.seenX = Number.isFinite(p.x) ? p.x : 0; this.seenZ = Number.isFinite(p.z) ? p.z : 0; this.hasSeen = true;
    }
  }

  private isMoving(): boolean {
    const p = this.game.player;
    if (p.vehicle) return Math.abs(p.vehicle.speed) > 3;
    return p.moveSpeed > 2;
  }

  private recordEscape(): void {
    const p = this.game.player.position;
    const x = Number.isFinite(p.x) ? p.x : 0;
    const z = Number.isFinite(p.z) ? p.z : 0;
    let color = 0; let kind = 'on foot';
    const v = this.game.player.vehicle;
    if (v) {
      kind = v.kind;
      try { color = (v.bodyMat as any)?.color?.getHex?.() ?? 0; } catch { color = 0; }
      if (typeof color !== 'number' || !Number.isFinite(color)) color = 0;
    }
    const sx = this.hasSeen ? this.seenX : x;
    const sz = this.hasSeen ? this.seenZ : z;
    this.entries.unshift({ x, z, seenX: sx, seenZ: sz, color, kind, at: this.hourClock, realAt: this.game.time, strength: 1 });
    if (this.entries.length > MAX_ENTRIES) this.entries.length = MAX_ENTRIES;
    this.save();
    this.game.hud.toast('THEY FILED IT', `cops logged your escape in ${districtAt(x, z).name} - burn the memory`);
  }

  private load(): void {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) ?? '{}') as { entries?: MemoryEntry[]; day?: number };
      if (Array.isArray(s.entries)) {
        for (const e of s.entries) {
          if (e && Number.isFinite(e.x) && Number.isFinite(e.z) && Number.isFinite(e.at)) {
            this.entries.push({ x: e.x, z: e.z, seenX: Number.isFinite(e.seenX) ? e.seenX : e.x, seenZ: Number.isFinite(e.seenZ) ? e.seenZ : e.z, color: Number(e.color) || 0, kind: String(e.kind ?? 'on foot'), at: e.at, realAt: Number.isFinite(e.realAt) ? e.realAt : -1, strength: Math.min(1, Math.max(0.1, Number(e.strength) || 1)) });
          }
        }
      }
      if (this.entries.length > MAX_ENTRIES) this.entries.length = MAX_ENTRIES;
      this.dayCount = typeof s.day === 'number' && Number.isFinite(s.day) ? Math.max(0, s.day | 0) : 0;
    } catch { this.entries = []; this.dayCount = 0; }
  }

  private save(): void {
    try { localStorage.setItem(KEY, JSON.stringify({ entries: this.entries, day: this.dayCount })); } catch { /* private mode */ }
  }

  private wantedHeat(): number {
    const w = this.game.wanted?.heat;
    return typeof w === 'number' && Number.isFinite(w) ? w : 0;
  }

  private wantedLevel(): number {
    const w = this.game.wanted?.level;
    return typeof w === 'number' && Number.isFinite(w) ? w : 0;
  }

  /** Pre-seed a roadblock + patrol near the remembered escape, once per heat climb. */
  private seed(): void {
    const e = this.entries[0];
    if (!e || this.seeded) return;
    this.seeded = true;
    let dx = e.x - e.seenX; let dz = e.z - e.seenZ;
    const len = Math.hypot(dx, dz);
    if (len < 1) { dx = 1; dz = 0; } else { dx /= len; dz /= len; }
    // Nearest road line: vertical (x = snap) when x is closer, else horizontal.
    const rx = City.snapRoad(e.x); const rz = City.snapRoad(e.z);
    const vertical = Math.abs(e.x - rx) <= Math.abs(e.z - rz);
    const along = vertical ? e.z : e.x;
    const shift = 16 * (vertical ? (dz >= 0 ? 1 : -1) : (dx >= 0 ? 1 : -1));
    const cx = vertical ? rx : along + shift;
    const cz = vertical ? along + shift : rz;
    if (this.game.city.isWater(cx, cz)) return; // stay seeded: no retry loop on water
    this.blockX = cx; this.blockZ = cz; this.blockAge = 0;
    const yaw0 = vertical ? (dz >= 0 ? 0 : Math.PI) : (dx >= 0 ? Math.PI / 2 : -Math.PI / 2);
    for (let i = 0; i < 2; i++) {
      const car = this.game.spawnVehicle('police', new THREE.Vector3(cx + (vertical ? 2.2 : 0), 0.9, cz + (vertical ? 0 : 2.2)), yaw0 + (i === 0 ? 1.05 : -1.05));
      car.driver = 'ai'; car.siren = true; car.input.handbrake = true;
      this.blockCars.push(car);
    }
    for (let i = 0; i < this.cones.length; i++) {
      const lat = -4 + i * 1.4;
      const back = 5.5 + (i % 2) * 1.2;
      const x = vertical ? cx - dx * back : cx + lat - dx * back;
      const z = vertical ? cz + lat - dz * back : cz - dz * back;
      this.cones[i].set(x, 0, z);
      this.cones[i].setVisible(true);
    }
    // Patrol: spawn behind the remembered spot, facing along the old route, drive to the block.
    const px = e.x - dx * 38; const pz = e.z - dz * 38;
    if (!this.game.city.isWater(px, pz)) {
      try {
        const car = this.game.spawnVehicle('police', new THREE.Vector3(px, 0.9, pz), Math.atan2(dx, dz));
        car.driver = 'ai'; car.siren = true;
        this.patrol = car;
        this.patrolDriver = new Driver(car);
        this.patrolDriver.lane = 2.2; this.patrolDriver.cruise = 22; this.patrolDriver.aggression = 0.3;
        this.patrolDriver.goal = _goal.set(cx, 0, cz);
      } catch { this.patrol = null; this.patrolDriver = null; }
    }
    this.notice = `They remember you in ${districtAt(e.x, e.z).name} - roadblocks ahead`;
    this.noticeUntil = this.game.time + 6;
    this.game.hud.toast('THEY REMEMBER', `roadblock set where you ran - ${districtAt(e.x, e.z).name}`);
  }

  private clearBlock(): void {
    for (const c of this.blockCars) {
      if (!c.destroyed && this.game.vehicles.includes(c)) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    }
    this.blockCars.length = 0;
    for (const h of this.cones) h.setVisible(false);
    if (this.patrol && !this.patrol.destroyed && this.game.vehicles.includes(this.patrol)) {
      try { this.game.removeVehicle(this.patrol); } catch { /* gone */ }
    }
    this.patrol = null; this.patrolDriver = null;
  }

  private pay(price: number, reason: string): boolean {
    if (this.game.player.cash < price) { this.game.hud.toast('NOT ENOUGH CASH', `${price} dollars needed`); return false; }
    this.game.bus.emit('cash', { amount: -price, reason });
    return true;
  }

  private burn(): void {
    if (this.disposed) return;
    if (!this.entries.length) { this.game.hud.toast('NO MEMORY', 'no escape on file'); return; }
    if (!this.pay(BURN_COST, 'burn pursuit memory')) return;
    this.entries.length = 0;
    this.clearBlock();
    this.seeded = false;
    this.save();
    this.game.hud.toast('MEMORY BURNED', 'the file is ash - they start blind');
  }

  private fade(): void {
    if (this.disposed) return;
    const e = this.entries[0];
    if (!e) { this.game.hud.toast('NO MEMORY', 'nothing to fade'); return; }
    if (!this.pay(FADE_COST, 'fade pursuit memory')) return;
    e.strength *= 0.5;
    if (e.strength <= 0.25) {
      this.entries.shift();
      if (!this.entries.length) this.clearBlock();
      this.game.hud.toast('MEMORY FADED', 'the trail is cold enough');
    } else {
      this.game.hud.toast('MEMORY FADED', 'their grip on the spot is weaker now');
    }
    this.save();
  }

  private rows(): { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] {
    const e = this.entries[0];
    if (!e) return [
      { t: 'Cop Memory', s: 'No escape on file', c: '#ff9aa8' },
      { t: 'Escape a chase moving', s: 'Cops file where you ran to', dim: true },
    ];
    const age = Math.max(0, this.hourClock - e.at);
    return [
      { t: 'Last escape', s: `${districtAt(e.x, e.z).name} (${Math.round(e.x)}, ${Math.round(e.z)}) - ${e.kind} - grip ${Math.round(e.strength * 100)}% - ${Math.round(age)}h old`, c: '#ff9aa8' },
      { t: `Fade memory - ${FADE_COST} dollars`, s: 'Halves their grip on the spot', act: () => this.fade() },
      { t: `Burn all - ${BURN_COST} dollars`, s: 'Hold at a safehouse or respray instead', act: () => this.burn() },
    ];
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private refreshSafehouse(): void {
    let x = SAFE_FALLBACK.x; let z = SAFE_FALLBACK.z;
    try {
      const p = (this.game as any).properties?.respawnPoint?.() as THREE.Vector3 | null | undefined;
      if (p && Number.isFinite(p.x) && Number.isFinite(p.z)) { x = p.x; z = p.z; }
    } catch { /* safehouse optional */ }
    const key = `${x},${z}`;
    if (key !== this.safeKey) {
      this.safeKey = key; this.safeX = x; this.safeZ = z;
      this.ringSafe.set(x, 0.05, z, 3);
    }
  }

  private tick(): void {
    if (this.disposed) return;
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod >= 0 && this.prevTod < 6 && tod >= 6 && tod - this.prevTod < 12) this.dayCount++;
    if (tod >= 0 && tod < 24) { this.hourClock = this.dayCount * 24 + tod; this.prevTod = tod; }
    this.refreshSafehouse();
    // Decay: entries older than 3 in-game days fall off the ledger.
    let changed = false;
    let expired = false;
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i];
      if (e.realAt < 0) e.realAt = this.game.time;
      const age = this.game.time - e.realAt;
      const cap = Math.max(0, 1 - age / DECAY_REAL_S);
      if (cap < e.strength) { e.strength = cap; changed = true; }
      if (age >= DECAY_REAL_S || this.hourClock - e.at > DECAY_HOURS) { this.entries.splice(i, 1); changed = true; expired = true; }
    }
    if (expired) { this.save(); this.game.hud.toast('MEMORY FADED', 'ninety seconds on - the file went cold'); if (!this.entries.length) { this.clearBlock(); this.seeded = false; } }
    // Heat climbed 100+ while a memory is on file: pre-seed once per climb.
    if (this.entries.length && !this.seeded && this.wantedLevel() > 0 && this.wantedHeat() >= 100) this.seed();
  }

  private offer(o: { id: string; x: number; y: number; z: number; r: number; priority: number; hold: number; label: string; act: () => void }): void {
    if (this.disposed) return;
    const it = (this.game as any).interact;
    if (typeof it?.offer !== 'function') return;
    try { it.offer(o); } catch { /* arbiter not ready yet: skip this frame, never throw */ }
  }

  update(dt: number): void {
    if (this.disposed) return;
    this.tickAcc += dt;
    if (this.tickAcc >= 1) { this.tickAcc = 0; this.tick(); }
    const has = this.entries.length > 0;
    if (this.ringVis !== has) {
      this.ringVis = has;
      this.ringSafe.setVisible(has); this.ringRespray.setVisible(has);
    }
    const e = this.entries[0];
    if (e) {
      this.memBlip.x = e.x; this.memBlip.z = e.z;
      this.game.frameBlips.push(this.memBlip);
      this.burnBlip.x = this.safeX; this.burnBlip.z = this.safeZ;
      this.game.frameBlips.push(this.burnBlip);
      this.burnBlip.x = RESPRAY.x; this.burnBlip.z = RESPRAY.z;
      this.game.frameBlips.push(this.burnBlip);
      if (this.seeded) {
        this.blockBlip.x = this.blockX; this.blockBlip.z = this.blockZ;
        this.game.frameBlips.push(this.blockBlip);
      }
    }
    // One plain-English line for 6 s when a remembered roadblock is seeded;
    // nothing on the HUD otherwise (numbers stay in debug() and the phone).
    if (!has || this.game.time >= this.noticeUntil) this.noticeUntil = -1;
    this.setHud(this.noticeUntil >= 0 ? this.notice : '');
    if (has && !this.game.player.vehicle && !this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - this.safeX) ** 2 + (p.z - this.safeZ) ** 2 < 36) {
        this.offer({ id: 'pursuit-memory-burn-safehouse', x: this.safeX, y: 1, z: this.safeZ, r: 6, priority: 6, hold: 1.5, label: `Burn cop memory - ${BURN_COST} dollars`, act: () => { if (!this.disposed) this.burn(); } });
      }
      if ((p.x - RESPRAY.x) ** 2 + (p.z - RESPRAY.z) ** 2 < 36) {
        this.offer({ id: 'pursuit-memory-burn-respray', x: RESPRAY.x, y: 1, z: RESPRAY.z, r: 6, priority: 6, hold: 1.5, label: `Burn cop memory at respray - ${BURN_COST} dollars`, act: () => { if (!this.disposed) this.burn(); } });
      }
    }
    // Roadblock hold + lifetime.
    if (this.blockCars.length) {
      this.blockAge += dt;
      for (const c of this.blockCars) if (!c.destroyed) { c.input.throttle = 0; c.input.steer = 0; c.input.handbrake = true; }
      if (this.blockAge > BLOCK_LIFE) { this.clearBlock(); this.seeded = false; }
      else if (this.wantedLevel() === 0 && this.blockAge > 25) this.clearBlock();
    }
  }

  fixedUpdate(dt: number): void {
    if (this.disposed || !this.patrol || !this.patrolDriver) return;
    if (this.patrol.destroyed || !this.game.vehicles.includes(this.patrol)) { this.patrol = null; this.patrolDriver = null; return; }
    const d = Math.hypot(this.patrol.position.x - this.blockX, this.patrol.position.z - this.blockZ);
    if (d < 10) {
      this.patrol.input.throttle = 0; this.patrol.input.steer = 0; this.patrol.input.handbrake = true;
      this.patrolDriver = null;
      return;
    }
    this.patrolDriver.goal = _goal.set(this.blockX, 0, this.blockZ);
    this.patrolDriver.update(dt, this.game.vehicles);
    this.patrolDriver.snapIfLost?.();
  }

  busy(): boolean { return this.blockCars.length > 0 || this.patrol !== null; }

  debug(): { active: boolean; visible: boolean; entries: number; seeded: boolean; blockCars: number; spot: { x: number; z: number } | null; strength: number; ageS: number } {
    const e = this.entries[0];
    return {
      active: this.entries.length > 0,
      visible: !!this.lastHud,
      entries: this.entries.length,
      seeded: this.seeded,
      blockCars: this.blockCars.length,
      spot: e ? { x: Math.round(e.x), z: Math.round(e.z) } : null,
      strength: e ? Math.round(e.strength * 100) / 100 : 0,
      ageS: e && e.realAt >= 0 ? Math.max(0, this.game.time - e.realAt) : 0,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.clearBlock();
    this.ringSafe.remove(); this.ringRespray.remove();
    for (const h of this.cones) h.remove();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).pursuitMemory;
  }
}
