import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';
import { City } from '../world/City';

type Family = 'delivery' | 'truck' | 'garbage';
type Pt = { x: number; z: number };

const FAMILY_BY_VEHICLE: Record<string, Family> = {
  delivery: 'delivery', 'delivery-flat': 'delivery', van: 'delivery',
  truck: 'truck', 'truck-flat': 'truck',
  'garbage-truck': 'garbage',
};
const TITLES: Record<Family, string> = { delivery: 'DELIVERY RUN', truck: 'FREIGHT HAUL', garbage: 'GARBAGE ROUTE' };
const DROP_LABEL: Record<Family, string> = { delivery: 'DROP', truck: 'DROP', garbage: 'DUMP' };
const COLOURS: Record<Family, number> = { delivery: 0x35d6ff, truck: 0xffb02e, garbage: 0x8ee65a };
const BASE_PER_DROP: Record<Family, number> = { delivery: 90, truck: 130, garbage: 110 };
const ARRIVE_M = 11;
const BIN_R = 6.5; // m — kerb sweep radius (bins sit 10.5 m off centre, lane 6.4 m)
const BIN_NEAR_M = 20; // m — close enough to count as having passed a bin
const BIN_MISS_M = 12; // m — receding beyond this after BIN_NEAR_M means the bin was missed
const BIN_SPEED_BONUS_MPS = 20; // sweeping a bin faster than this earns a speed bonus
const BIN_SPEED_BONUS_TIME = 2; // seconds added to the route timer per fast sweep
const BIN_RECOVERED_TIME = 1; // seconds added when a warned-missed bin is swept on re-approach
const MAX_BIN_COUNT = 5;
const DROP_SPEED = 6; // m/s — slow down to unload
const CARGO_REPAIR_COST = 40;
const CARGO_REPAIR_AMOUNT = 20; // damage points per repair (20% of max)
const CARGO_TRIGGER_R = 3.4; // same as Shops
const CARGO_SLOW_KMH = 10;
// Mirrors the spray/repair shop pads in src/systems/Shops.ts.
const SHOP_PADS: Pt[] = (() => {
  const P = City.PITCH;
  return [
    { x: P + 6.4, z: P / 2 },
    { x: 2 * P + 6.4, z: 1.5 * P },
    { x: -5 * P + 6.4, z: -P / 2 },
    { x: -P + 6.4, z: 4.5 * P },
  ];
})();

export class OddJobs implements System {
  private root: HTMLDivElement;
  private titleEl: HTMLDivElement;
  private bodyEl: HTMLDivElement;
  private cargoEl: HTMLDivElement;
  private cargoFill: HTMLDivElement;
  private cargoLabel: HTMLSpanElement;
  private beam: THREE.Group;
  private beamMat: THREE.MeshBasicMaterial;
  private ringMat: THREE.MeshBasicMaterial;
  private active = false;
  private family: Family = 'delivery';
  private vehicle: Vehicle | null = null;
  private levels: Record<Family, number> = { delivery: 1, truck: 1, garbage: 1 };
  private timeLeft = 0;
  private timeTotal = 1;
  private drops: Pt[] = [];
  private dropIdx = 0;
  private bins: Pt[] = [];
  private binIdx = 0;
  private binPrevD = Infinity;
  private binNear = false;
  private binMissedWarned = false;
  private binMeshes: THREE.Mesh[] = [];
  private cargoDamage = 0; // 0..100
  private chainFamily: Family | null = null;
  private chainTimer = 0; // seconds left to press J for a chain route
  private chainDepth = 0; // offered chain step: 1 = +25%, 2 = +50%, 3 = +75% (cap)
  private chainTaken = 0; // chain step of the running route (0 = not a chain)
  private chainBonus = 1; // 1 + 0.25 * chainTaken while a chained route is running
  private chainLowPinged = false; // L396: one ping per chain offer, once it drops to <=10 s
  private repairCooldownUntil = 0;
  private repairWarnUntil = 0;
  private cargoOkUntil = 0;
  private readonly _dropV = new THREE.Vector3();

  constructor(private game: Game) {
    this.root = document.createElement('div');
    this.root.id = 'odd-job';
    this.root.innerHTML = `<div id="odd-job-title"></div><div id="odd-job-body"></div>
      <div id="odd-job-cargo"><span id="odd-job-cargo-label">CARGO</span><div id="odd-job-cargo-bar"><div id="odd-job-cargo-fill"></div></div></div>`;
    const ui = document.getElementById('ui');
    if (ui) ui.appendChild(this.root);
    const style = document.createElement('style');
    style.textContent = `
      #odd-job { position:absolute; left:50%; top:372px; transform:translateX(-50%); min-width:320px; text-align:center;
        background:rgba(8,10,14,.72); border:1px solid rgba(53,214,255,.55); border-radius:10px; padding:8px 16px 10px;
        pointer-events:none; opacity:0; transition:opacity .2s; box-shadow:0 4px 24px rgba(0,0,0,.55); }
      #odd-job.on { opacity:1; }
      #odd-job.idle { top:auto; bottom:122px; min-width:0; padding:3px 14px 4px; border-radius:16px; }
      #odd-job.idle #odd-job-title { font-size:15px; letter-spacing:3px; display:inline; margin-right:8px; }
      #odd-job.idle #odd-job-body { font-size:14px; display:inline; }
      #odd-job-title { font-family:'Bebas Neue'; font-size:22px; letter-spacing:5px; color:#35d6ff; text-shadow:0 2px 8px rgba(0,0,0,.9); }
      #odd-job-body { font-family:'Bebas Neue'; font-size:18px; letter-spacing:2px; color:#fff; text-shadow:0 2px 6px rgba(0,0,0,.9); line-height:1.35; }
      #odd-job-body .low { color:#ff6b6b; animation:oj-blink .5s steps(2) infinite; }
      #odd-job-body .slow { color:#ffd23f; }
      @keyframes oj-blink { 50% { opacity:.45; } }
      #odd-job-cargo { display:none; align-items:center; justify-content:center; gap:8px; margin-top:6px; }
      #odd-job-cargo.on { display:flex; }
      #odd-job-cargo-label { font-family:'Bebas Neue'; font-size:13px; letter-spacing:3px; color:#fff; }
      #odd-job-cargo-label.ok { color:#3ddc66; }
      #odd-job-cargo-bar { width:150px; height:8px; background:rgba(255,255,255,.14); border-radius:4px; overflow:hidden; }
      #odd-job-cargo-fill { height:100%; width:0%; background:#3ddc66; transition:width .15s; }`;
    document.head.appendChild(style);
    this.titleEl = this.root.querySelector('#odd-job-title')!;
    this.bodyEl = this.root.querySelector('#odd-job-body')!;
    this.cargoFill = this.root.querySelector('#odd-job-cargo-fill')!;
    this.cargoLabel = this.root.querySelector('#odd-job-cargo-label')!;
    this.cargoEl = this.root.querySelector('#odd-job-cargo')!;

    this.beamMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.2, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
    this.ringMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(2.3, 2.6, 36, 20, 1, true), this.beamMat);
    beam.position.y = 18;
    const ring = new THREE.Mesh(new THREE.RingGeometry(2.6, 3.6, 32), this.ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.15;
    this.beam = new THREE.Group();
    this.beam.add(beam, ring);
    this.beam.visible = false;
    this.beam.renderOrder = 3;
    this.game.gfx.scene.add(this.beam);

    const binGeo = new THREE.CylinderGeometry(0.45, 0.38, 1.0, 10);
    const binMat = new THREE.MeshStandardMaterial({ color: 0x2f8f3a, emissive: 0x8ee65a, emissiveIntensity: 0.7, roughness: 0.6 });
    for (let i = 0; i < MAX_BIN_COUNT; i++) {
      const m = new THREE.Mesh(binGeo, binMat);
      m.visible = false;
      this.game.gfx.scene.add(m);
      this.binMeshes.push(m);
    }

    try {
      const saved = JSON.parse(localStorage.getItem('havocbay-oddjobs') ?? '{}') as Partial<Record<Family, number>>;
      for (const k of Object.keys(this.levels) as Family[]) {
        if (Number.isFinite(saved[k]) && (saved[k] as number) >= 1) this.levels[k] = Math.min(10, Math.floor(saved[k] as number));
      }
    } catch { /* fresh levels */ }

    this.game.bus.on('impact', (e) => {
      if (!this.active || e.vehicle !== this.vehicle) return;
      const sev = e.force / Math.max(1, e.vehicle.spec.mass);
      if (sev <= 120) return;
      this.cargoDamage = Math.min(100, this.cargoDamage + Math.min(25, (sev - 120) * 0.3));
      if (this.cargoDamage >= 100) this.fail('cargo smashed');
    });
    this.game.bus.on('playerDied', () => this.fail(''));
    this.game.bus.on('vehicleDestroyed', (e) => { if (this.active && e.vehicle === this.vehicle) this.fail('your vehicle was wrecked'); });
  }

  private saveLevels() {
    try { localStorage.setItem('havocbay-oddjobs', JSON.stringify(this.levels)); } catch { /* private mode */ }
  }

  private roadPoint(from: Pt, minD: number, maxD: number): Pt | null {
    const lanes = [2.2, 6.4, -2.2, -6.4];
    for (let i = 0; i < 24; i++) {
      const k = Math.floor(Math.random() * (2 * City.HALF + 1)) - City.HALF;
      const along = (Math.random() * 2 - 1) * City.EXTENT;
      const lane = lanes[Math.floor(Math.random() * lanes.length)];
      const p: Pt = Math.random() < 0.5 ? { x: along, z: k * City.PITCH + lane } : { x: k * City.PITCH + lane, z: along };
      const d = Math.hypot(p.x - from.x, p.z - from.z);
      if (d >= minD && d <= maxD) return p;
    }
    return null;
  }

  /** Move a road-lane point out to the kerb (10.5 m off the nearest road centre). */
  private kerbPoint(p: Pt): Pt {
    const kx = Math.round(p.x / City.PITCH) * City.PITCH;
    const kz = Math.round(p.z / City.PITCH) * City.PITCH;
    if (Math.abs(p.x - kx) <= City.ROAD / 2 && Math.abs(p.z - kz) > City.ROAD / 2) {
      return { x: kx + (p.x - kx === 0 ? 1 : Math.sign(p.x - kx)) * 10.5, z: p.z };
    }
    if (Math.abs(p.z - kz) <= City.ROAD / 2) {
      return { x: p.x, z: kz + (p.z - kz === 0 ? 1 : Math.sign(p.z - kz)) * 10.5 };
    }
    return p;
  }

  private binCountFor(family: Family): number { if (family !== 'garbage') return 0; const lv = this.levels[family]; return lv >= 6 ? 5 : lv >= 3 ? 4 : 3; }
  private dropCount(family: Family): number { return 3 + Math.min(2, this.levels[family] - 1); }
  private rewardFor(family: Family): number {
    return Math.round(this.dropCount(family) * BASE_PER_DROP[family] * (1 + 0.25 * (this.levels[family] - 1)));
  }
  private cargoFactor(): number { return 1 - 0.6 * (this.cargoDamage / 100); }

  private cargoRepairWarn(big: string, small: string) {
    if (this.game.time < this.repairWarnUntil) return;
    this.repairWarnUntil = this.game.time + 3;
    this.game.hud?.toast(big, small, 2.5);
  }

  private start() {
    this.root.classList.remove('idle');
    const g = this.game;
    const pv = g.player.vehicle;
    if (!pv || pv.destroyed || g.dead) return;
    const family = FAMILY_BY_VEHICLE[pv.kind];
    if (!family) return;
    const isChain = this.chainFamily === family && this.chainTimer > 0;
    const lv = this.levels[family];
    let cur: Pt = { x: pv.position.x, z: pv.position.z };
    const bins: Pt[] = [];
    const wantBins = this.binCountFor(family);
    if (family === 'garbage' && wantBins > 0) {
      for (let attempt = 0; attempt < 3 && bins.length < wantBins; attempt++) {
        for (let i = bins.length; i < wantBins; i++) {
          const p = this.roadPoint(cur, 35, 200);
          if (!p) break;
          const b = this.kerbPoint(p);
          bins.push(b); cur = b;
        }
      }
    }
    const drops: Pt[] = [];
    for (let i = 0; i < this.dropCount(family); i++) {
      const p = this.roadPoint(cur, 70, 280);
      if (!p) break;
      drops.push(p); cur = p;
    }
    if (drops.length < 2 || (family === 'garbage' && bins.length < wantBins)) { g.hud?.toast('NO ROUTE', 'no drops nearby'); return; }
    // Route is viable: consume the chain offer (a mismatched family also ends it).
    this.chainTaken = isChain ? Math.min(3, Math.max(1, this.chainDepth)) : 0;
    this.chainFamily = null; this.chainTimer = 0; this.chainDepth = 0;
    this.chainBonus = 1 + 0.25 * this.chainTaken;
    let routeDist = 0; let prev = { x: pv.position.x, z: pv.position.z };
    for (const s of [...bins, ...drops]) { routeDist += Math.hypot(s.x - prev.x, s.z - prev.z); prev = s; }
    this.family = family; this.vehicle = pv; this.drops = drops; this.dropIdx = 0;
    this.bins = bins; this.binIdx = 0;
    this.binPrevD = Infinity; this.binNear = false; this.binMissedWarned = false;
    this.binMeshes.forEach((m, i) => { m.visible = !!bins[i]; if (bins[i]) m.position.set(bins[i].x, 0.5, bins[i].z); });
    this.cargoDamage = 0;
    this.repairCooldownUntil = 0;
    this.cargoOkUntil = 0;
    this.timeTotal = Math.max(120, Math.min(300, routeDist / 9 + 45));
    this.timeLeft = this.timeTotal;
    this.active = true;
    this.placeBeam(bins.length ? bins[0] : this.drops[0], COLOURS[family]);
    (g as any).oddJobs = { family, level: lv, drops: drops.length, bins: bins.length, cargoDamage: 0, timeTotal: this.timeTotal, chain: isChain, chainStep: this.chainTaken };
    g.bus.emit('mission', { kind: 'start', id: `oddjob-${family}`, text: `${TITLES[family]} LV${lv} · ${bins.length ? `${bins.length} bins + ` : ''}${drops.length} drops${isChain ? ` · CHAIN +${this.chainTaken * 25}%` : ''}` });
    g.hud?.toast(isChain ? `${TITLES[family]} CHAIN +${this.chainTaken * 25}%` : TITLES[family], `LV${lv} · ${bins.length ? `${bins.length} bins + ` : ''}${drops.length} drops · est $${Math.round(this.rewardFor(family) * this.chainBonus)}`, 3);
  }

  private hideBins() {
    for (const m of this.binMeshes) m.visible = false;
    this.bins = []; this.binIdx = 0;
    this.binPrevD = Infinity; this.binNear = false; this.binMissedWarned = false;
  }

  private placeBeam(p: Pt, colour: number) {
    this.beam.visible = true;
    this.beam.position.set(p.x, 0, p.z);
    this.beamMat.color.set(colour);
    this.ringMat.color.set(colour);
  }

  private fail(reason: string) {
    if (!this.active) return;
    this.active = false; this.vehicle = null; this.drops = []; this.dropIdx = 0;
    this.hideBins();
    this.chainFamily = null; this.chainTimer = 0; this.chainDepth = 0; this.chainTaken = 0; this.chainBonus = 1;
    this.chainLowPinged = false;
    this.beam.visible = false;
    this.cargoEl.classList.remove('on');
    (this.game as any).oddJobs = undefined;
    if (reason) {
      this.game.bus.emit('mission', { kind: 'fail', id: `oddjob-${this.family}`, text: reason });
      this.game.hud?.toast('ROUTE FAILED', reason, 2.5);
    }
    this.renderIdle();
  }

  private complete() {
    const g = this.game;
    const lv = this.levels[this.family];
    const base = this.rewardFor(this.family);
    const timeBonus = this.timeLeft > this.timeTotal * 0.15 ? 1.2 : 1;
    const wasChain = this.chainTaken > 0;
    const takenStep = this.chainTaken;
    const amount = Math.max(20, Math.round(base * this.cargoFactor() * timeBonus * this.chainBonus));
    this.levels[this.family] = Math.min(10, lv + 1);
    this.saveLevels();
    // Chain streak: a completion re-arms J for 30 s at the next step (+25% -> +50% -> +75%, cap x3).
    const nextStep = wasChain ? Math.min(3, takenStep + 1) : 1;
    const rearmed = !wasChain || takenStep < 3;
    if (rearmed) { this.chainFamily = this.family; this.chainTimer = 30; this.chainDepth = nextStep; }
    else { this.chainFamily = null; this.chainTimer = 0; this.chainDepth = 0; }
    this.chainTaken = 0;
    this.chainBonus = 1;
    this.chainLowPinged = false;
    const cargoNote = this.cargoDamage > 30 ? `cargo ${Math.round(100 - this.cargoDamage)}% intact` : 'cargo intact';
    const binsUp = this.family === 'garbage' && ((lv < 3 && lv + 1 >= 3) || (lv < 6 && lv + 1 >= 6)) ? ` · next run: ${this.binCountFor(this.family)} bins` : '';
    this.active = false; this.vehicle = null; this.drops = []; this.dropIdx = 0;
    this.hideBins();
    this.beam.visible = false;
    this.cargoEl.classList.remove('on');
    (g as any).oddJobs = undefined;
    g.bus.emit('mission', { kind: 'pass', id: `oddjob-${this.family}`, text: `$${amount}` });
    g.bus.emit('cash', { amount, reason: `odd job: ${this.family} LV${lv}${wasChain ? ' CHAIN' : ''}` });
    g.shake = Math.max(g.shake, 0.015);
    g.hud?.toast(`${TITLES[this.family]} DONE +$${amount}`, `${cargoNote}${timeBonus > 1 ? ' · time bonus' : ''}${wasChain ? ` · CHAIN +${takenStep * 25}%` : ''}${rearmed ? ` · press J in 30s for CHAIN x${nextStep} +${nextStep * 25}%` : ' · chain streak complete (x3)'}${binsUp} · level up — next run LV${lv + 1}`, 3.5);
    this.renderIdle();
  }

  private renderIdle() {
    const pv = this.game.player.vehicle;
    const family = pv ? FAMILY_BY_VEHICLE[pv.kind] : undefined;
    const show = !!family && !pv!.destroyed && !this.game.dead && !this.game.autopilot.active;
    this.root.classList.toggle('on', show);
    this.root.classList.add('idle');
    this.cargoEl.classList.remove('on');
    if (!show) return;
    const chained = this.chainFamily === family && this.chainTimer > 0;
    const step = chained ? Math.min(3, Math.max(1, this.chainDepth)) : 0;
    const binPart = family === 'garbage' ? `${this.binCountFor(family!)} bins + ` : '';
    const lv = this.levels[family!];
    const tierPart = family === 'garbage' && lv < 3 ? ' · 4 BINS AT LV3 · 5 BINS AT LV6' : family === 'garbage' && lv < 6 ? ' · 5 BINS AT LV6' : '';
    this.titleEl.textContent = chained ? `${TITLES[family!]} · CHAIN x${step}!` : TITLES[family!];
    if (chained && this.chainTimer <= 10) {
      this.bodyEl.innerHTML = `J — chain route +${step * 25}% · <span class="low">${Math.ceil(this.chainTimer)}s left</span> · LV${lv} · ${binPart}${this.dropCount(family!)} drops · est $${Math.round(this.rewardFor(family!) * (1 + 0.25 * step))}${tierPart}`;
    } else {
      this.bodyEl.textContent = chained
        ? `J — chain route +${step * 25}% · ${Math.ceil(this.chainTimer)}s left · LV${lv} · ${binPart}${this.dropCount(family!)} drops · est $${Math.round(this.rewardFor(family!) * (1 + 0.25 * step))}${tierPart}`
        : `J — start route · LV${lv} · ${binPart}${this.dropCount(family!)} drops · est $${this.rewardFor(family!)}${tierPart}`;
    }
  }

  update(dt: number) {
    const g = this.game;
    if (g.input.pressed('KeyJ')) {
      if (this.active) this.fail('route called off');
      else this.start();
    }
    if (!this.active) {
      const pv = g.player.vehicle;
      let chainTick = false;
      if (this.chainTimer > 0) {
        const before = Math.ceil(this.chainTimer);
        this.chainTimer = Math.max(0, this.chainTimer - dt);
        chainTick = Math.ceil(this.chainTimer) !== before;
        if (this.chainTimer <= 0) { this.chainFamily = null; this.chainDepth = 0; this.chainLowPinged = false; }
        else if (this.chainTimer <= 10 && !this.chainLowPinged && pv && this.chainFamily === FAMILY_BY_VEHICLE[pv.kind]) {
          this.chainLowPinged = true;
          g.bus.emit('ping', { kind: 'oddjob-chain', threshold: 10, distance: 0, position: new THREE.Vector3(pv.position.x, pv.position.y + 1, pv.position.z) });
        }
      }
      const show = !!pv && !!FAMILY_BY_VEHICLE[pv.kind] && !pv.destroyed && !g.dead && !g.autopilot.active;
      if (this.root.classList.contains('on') !== show || chainTick) this.renderIdle();
      return;
    }
    const pv = g.player.vehicle;
    if (!pv || pv !== this.vehicle || pv.destroyed || g.dead) { this.fail('left the vehicle'); return; }
    if (this.cargoDamage >= 100) { this.fail('cargo smashed'); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.fail('ran out of time'); return; }

    // Cargo repair: slow roll-in at a spray/repair shop pad, $40 per 20% restored.
    let nearPad = false;
    let nearestPadDist = Infinity;
    if (this.cargoDamage > 0) {
      for (const pad of SHOP_PADS) {
        const dx = pv.position.x - pad.x, dz = pv.position.z - pad.z;
        const dPad = Math.hypot(dx, dz);
        if (dPad < nearestPadDist) nearestPadDist = dPad;
        if (dPad < CARGO_TRIGGER_R) { nearPad = true; break; }
      }
      if (nearPad) {
        if (Math.abs(pv.speedKmh) > CARGO_SLOW_KMH) {
          this.cargoRepairWarn('TOO FAST', 'slow under 10 km/h to repair cargo');
        } else if (g.player.cash < CARGO_REPAIR_COST) {
          this.cargoRepairWarn(`NEED $${CARGO_REPAIR_COST}`, 'cargo repair is not free');
        } else if (g.time >= this.repairCooldownUntil) {
          const before = this.cargoDamage;
          charge(g, CARGO_REPAIR_COST, 'cargo repair');
          this.cargoDamage = Math.max(0, this.cargoDamage - CARGO_REPAIR_AMOUNT);
          if (before > 30 && this.cargoDamage <= 30) this.cargoOkUntil = g.time + 3;
          this.repairCooldownUntil = g.time + 2;
          const oj = (g as any).oddJobs;
          if (oj) oj.cargoDamage = this.cargoDamage;
          g.shake = Math.max(g.shake, 0.005);
          (g as any).fx?.emit?.('sparks', this._dropV.set(pv.position.x, pv.position.y + 1, pv.position.z), { count: 10, intensity: 0.8 });
          g.hud?.toast('CARGO REPAIRED', `-$${CARGO_REPAIR_COST} · cargo ${Math.round(100 - this.cargoDamage)}% intact`);
        }
      }
    }

    const inBins = this.family === 'garbage' && this.binIdx < this.bins.length;
    const target = inBins ? this.bins[this.binIdx] : this.drops[this.dropIdx];
    const d = Math.hypot(target.x - pv.position.x, target.z - pv.position.z);
    if (d < 400) g.frameBlips.push({ x: target.x, z: target.z, color: `#${COLOURS[this.family].toString(16).padStart(6, '0')}` });
    if (inBins) {
      if (d < BIN_NEAR_M) this.binNear = true;
      if (this.binNear && !this.binMissedWarned && d > BIN_MISS_M && d > this.binPrevD) {
        this.binMissedWarned = true;
        g.hud?.toast('BIN MISSED — TURN BACK', `BIN ${this.binIdx + 1}/${this.bins.length} · ${Math.round(d)} M AWAY`, 2.5);
      }
      this.binPrevD = d;
    }
    const tooFast = !inBins && d < ARRIVE_M && Math.abs(pv.speed) >= DROP_SPEED;
    if (inBins && d < BIN_R) {
      (g as any).fx?.emit?.('dust', this._dropV.set(target.x, 0.6, target.z), { intensity: 0.7 });
      const speedBonus = Math.abs(pv.speed) > BIN_SPEED_BONUS_MPS;
      if (speedBonus) {
        this.timeLeft += BIN_SPEED_BONUS_TIME;
        (g as any).floaters?.spawn(`SPEED BONUS +${BIN_SPEED_BONUS_TIME}s`, this._dropV.set(target.x, 1.2, target.z), '#8ee65a', 1.25);
      }
      const recovered = this.binMissedWarned;
      if (recovered) {
        this.timeLeft += BIN_RECOVERED_TIME;
        (g as any).floaters?.spawn(`RECOVERED BIN +${BIN_RECOVERED_TIME}s`, this._dropV.set(target.x, 1.2, target.z), '#ffd23f', 1.25);
      }
      if (this.binMeshes[this.binIdx]) this.binMeshes[this.binIdx].visible = false;
      this.binIdx++;
      this.binPrevD = Infinity; this.binNear = false; this.binMissedWarned = false;
      if (this.binIdx >= this.bins.length) {
        this.placeBeam(this.drops[this.dropIdx], COLOURS[this.family]);
        g.bus.emit('mission', { kind: 'checkpoint', id: `oddjob-${this.family}`, text: `all ${this.bins.length} bins swept` });
        g.hud?.toast('BINS SWEPT!', `${this.drops.length} dumps to go${speedBonus ? ' · SPEED BONUS +2s' : ''}${recovered ? ` · RECOVERED +${BIN_RECOVERED_TIME}s` : ''}`, 2);
      } else {
        this.placeBeam(this.bins[this.binIdx], COLOURS[this.family]);
        g.bus.emit('mission', { kind: 'checkpoint', id: `oddjob-${this.family}`, text: `bin ${this.binIdx} swept` });
        g.hud?.toast(`BIN ${this.binIdx} SWEPT`, `${this.bins.length - this.binIdx} bins left${speedBonus ? ' · SPEED BONUS +2s' : ''}${recovered ? ` · RECOVERED +${BIN_RECOVERED_TIME}s` : ''}`, 2);
      }
    } else if (!inBins && d < ARRIVE_M && !tooFast) {
      (g as any).fx?.emit?.('dust', this._dropV.set(target.x, 0.6, target.z), { intensity: 0.7 });
      this.dropIdx++;
      if (this.dropIdx >= this.drops.length) { this.complete(); return; }
      this.placeBeam(this.drops[this.dropIdx], COLOURS[this.family]);
      g.bus.emit('mission', { kind: 'checkpoint', id: `oddjob-${this.family}`, text: `${DROP_LABEL[this.family]} ${this.dropIdx} done` });
      g.hud?.toast(`${DROP_LABEL[this.family]} ${this.dropIdx} DONE`, `${this.drops.length - this.dropIdx} to go · cargo ${Math.round(100 - this.cargoDamage)}% intact`, 2);
    }

    const pulse = 0.55 + Math.sin(g.time * 5) * 0.25;
    this.beamMat.opacity = 0.14 + pulse * 0.12;
    this.ringMat.opacity = 0.7 + pulse * 0.3;
    const s = 1 + Math.sin(g.time * 4) * 0.07;
    this.beam.scale.set(s, 1, s);

    const secs = Math.ceil(this.timeLeft);
    const est = Math.max(20, Math.round(this.rewardFor(this.family) * this.cargoFactor() * this.chainBonus));
    this.root.classList.add('on');
    this.cargoEl.classList.add('on');
    const cargoOk = g.time < this.cargoOkUntil && this.cargoDamage <= 30;
    this.titleEl.textContent = `${TITLES[this.family]} · LV${this.levels[this.family]}${this.chainTaken > 0 ? ` · CHAIN x${this.chainTaken} +${this.chainTaken * 25}%` : ''}`;
    this.bodyEl.innerHTML =
      `${inBins ? `BIN ${this.binIdx + 1}/${this.bins.length}` : `${DROP_LABEL[this.family]} ${this.dropIdx + 1}/${this.drops.length}`} · ${g.city.districtAt(target.x, target.z).name} · ${Math.round(d)} m` +
      (tooFast ? ' · <span class="slow">SLOW TO DROP</span>' : '') +
      (!cargoOk && nearPad && this.cargoDamage > 0 ? (Math.abs(pv.speedKmh) > CARGO_SLOW_KMH ? ' · <span class="slow">SLOW &lt;10 KM/H FOR CARGO REPAIR</span>' : ` · <span class="slow">CARGO REPAIR $${CARGO_REPAIR_COST}</span>`) : !cargoOk && !nearPad && this.cargoDamage > 30 ? ` · <span class="slow">REPAIR ${Math.round(nearestPadDist)} M · $${CARGO_REPAIR_COST}</span>` : '') +
      ` · <span${secs <= 10 ? ' class="low"' : ''}>${secs}s</span> · est $${est}`;
    this.cargoLabel.textContent = cargoOk ? `CARGO OK ✓ ${Math.round(100 - this.cargoDamage)}%` : `CARGO ${Math.round(100 - this.cargoDamage)}%`;
    this.cargoLabel.classList.toggle('ok', cargoOk);
    this.cargoFill.style.width = `${Math.round(100 - this.cargoDamage)}%`;
    this.cargoFill.style.background = this.cargoDamage > 60 ? '#ff5252' : this.cargoDamage > 30 ? '#ffd23f' : '#3ddc66';
  }
}
