import { markers } from './InstancedMarkers';
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { City, rng } from '../world/City';

type Kind = 'cash' | 'health' | 'armor' | 'ammo' | 'wrench' | 'combo';

interface Pickup {
  kind: Kind;
  x: number; z: number; y: number; homeX: number; homeZ: number;
  value: number; // cash dollars, or ammo rounds
  ammoKey: string;
  group: THREE.Group; icon: THREE.Mesh; ring: THREE.Mesh; ringMat: THREE.MeshBasicMaterial;
  phase: number; hidden: boolean; respawnAt: number;
  vx: number; vz: number; repelT: number;
  dynamic: boolean; expiresAt: number; rare: boolean; trailAt: number;
  inRange: boolean; lockPulse: number; lockPulseDur: number; lastLockPulseAt: number; pingBand: number; stretch: number; releaseT: number; releaseFrom: number; spin: number; lockPingAt: number;
}

const RESPAWN_S = 180;
const DROP_LIFE_S = 90;
const MAX_DROPS = 12;
const CHAIN_S = 3;          // collect -> neighbours chain-pull for 3 s
const CHAIN_RADIUS = 9;     // chain pull reaches 9 m (base magnet: 4 m)
const REPEL_RADIUS = 9;     // heavy-crash scatter reaches 9 m
const CRASH_SEV = 50;       // impact force / vehicle mass above this scatters pickups

const KIND_INFO: Record<Kind, { blip: string; label: string }> = {
  cash: { blip: '#4ade80', label: 'CASH' },
  health: { blip: '#ff5a5a', label: 'HEALTH' },
  armor: { blip: '#60a5fa', label: 'ARMOR' },
  ammo: { blip: '#fbbf24', label: 'AMMO' },
  wrench: { blip: '#c084fc', label: 'REPAIR' },
  combo: { blip: '#ffd700', label: '2X COMBO' },
};

// Numeric form of the KIND_INFO blip colours, for tinting fx (FxOpts.color) without re-parsing hex per trail tick.
const KIND_TRAIL: Record<Kind, number> = {
  cash: parseInt(KIND_INFO.cash.blip.slice(1), 16),
  health: parseInt(KIND_INFO.health.blip.slice(1), 16),
  armor: parseInt(KIND_INFO.armor.blip.slice(1), 16),
  ammo: parseInt(KIND_INFO.ammo.blip.slice(1), 16),
  wrench: parseInt(KIND_INFO.wrench.blip.slice(1), 16),
  combo: parseInt(KIND_INFO.combo.blip.slice(1), 16),
};

const AMMO_CYCLE: { key: string; rounds: number }[] = [
  { key: 'pistol', rounds: 30 }, { key: 'smg', rounds: 60 }, { key: 'shotgun', rounds: 12 },
  { key: 'rifle', rounds: 45 }, { key: 'rpg', rounds: 2 },
];

/** Glowing spinning pickups on sidewalks: cash, health, armor, ammo, repair wrench.
 *  Static set respawns after 3 min; cash drops from dead peds / wrecked cars expire instead. */
export class Pickups implements System {
  private pickups: Pickup[] = [];
  private drops: Pickup[] = [];
  private geos: Record<Kind, THREE.BufferGeometry>;
  private mats: Record<Kind, THREE.MeshStandardMaterial>;
  private ringMats: Record<Kind, THREE.MeshBasicMaterial>;
  private rareMat: THREE.MeshStandardMaterial;
  private rareRingMat: THREE.MeshBasicMaterial;
  private ammoIdx = 0;
  private lastRarePingAt = -10; // L322: global rare-crate ping cap (one per 0.3 s across all rare crates)
  private chainUntil = -1; private chainCount = 0;
  private lastCrashAt = -10;
  private _trail = new THREE.Vector3();

  constructor(private game: Game) {
    this.geos = {
      cash: new THREE.BoxGeometry(0.72, 0.22, 0.46),
      health: new THREE.BoxGeometry(0.5, 0.5, 0.5),
      armor: new THREE.BoxGeometry(0.55, 0.68, 0.2),
      ammo: new THREE.CylinderGeometry(0.19, 0.19, 0.58, 10),
      wrench: new THREE.TorusGeometry(0.28, 0.1, 8, 18),
      combo: new THREE.OctahedronGeometry(0.36),
    };
    const mkMat = (color: number) => new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 1.7, roughness: 0.35, metalness: 0.1 });
    this.mats = { cash: mkMat(0x2fbf4a), health: mkMat(0xffd9d9), armor: mkMat(0x2f6fd0), ammo: mkMat(0xd99a1e), wrench: mkMat(0x9b59d0), combo: mkMat(0xffd700) };
    // Health reads as a white pack with a red glow; armor keeps its blue glow.
    this.mats.health.emissive = new THREE.Color(0xff2a2a);
    const mkRing = (color: number) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.75, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
    this.ringMats = { cash: mkRing(0x3ddc66), health: mkRing(0xff5252), armor: mkRing(0x4da6ff), ammo: mkRing(0xffb52e), wrench: mkRing(0xc77dff), combo: mkRing(0xffd700) };
    this.rareMat = mkMat(0xffd700);
    this.rareRingMat = mkRing(0xffd700);
    this.seedStatic();
    this.game.bus.on('pedHit', (e) => { if (e.killed) this.drop('cash', e.position.x, e.position.z, 40 + Math.floor(Math.random() * 60)); });
    this.game.bus.on('impact', (e) => this.onCrash(e));
    this.game.bus.on('vehicleDestroyed', (e) => {
      const x = e.vehicle.position.x, z = e.vehicle.position.z;
      const pl = this.game.player;
      const low = this.lowOnAmmo();
      if (pl.vehicle && !pl.vehicle.destroyed && pl.vehicle.health < 100 && Math.random() < 0.05) { // L406: damaged car — wreck drops a repair wrench instead of cash
        this.drop('wrench', x, z, 0);
        (this.game as any).floaters?.spawn('REPAIR', e.vehicle.position, KIND_INFO.wrench.blip, 1.2);
        this.game.hud?.toast('WRECK DROP', 'a wreck dropped a repair wrench', 2);
      } else if (low && Math.random() < 0.35) { // wreck drops a rare gold ammo crate instead of cash
        const ammo = AMMO_CYCLE[this.ammoIdx++ % AMMO_CYCLE.length];
        this.drop('ammo', x, z, ammo.rounds, true, ammo.key);
        (this.game as any).floaters?.spawn('AMMO!', e.vehicle.position, '#ffd700', 1.2);
        this.game.hud?.toast('RARE AMMO DROP', 'a wreck dropped a gold ammo crate', 2);
      } else if (!low && Math.random() < 0.15) { // hurt players: health/armor instead of cash
        const kind: Kind = pl.health < 100 && pl.armor >= 100 ? 'health' : pl.armor < 100 && pl.health >= 100 ? 'armor' : Math.random() < 0.5 ? 'health' : 'armor';
        this.drop(kind, x, z, 0);
        (this.game as any).floaters?.spawn(kind === 'health' ? '+HEALTH' : '+ARMOR', e.vehicle.position, KIND_INFO[kind].blip, 1.2);
        this.game.hud?.toast('WRECK DROP', kind === 'health' ? 'a wreck dropped a health pack' : 'a wreck dropped an armor pack', 2);
      } else this.drop('cash', x, z, 150 + Math.floor(Math.random() * 150));
    });
  }

  /** Heavy crash in the player's own car: break any chain and scatter pickups away from the impact. */
  private onCrash(e: { vehicle: { position: THREE.Vector3; spec: { mass: number } }; force: number; point: THREE.Vector3 }) {
    const g = this.game, pl = g.player;
    if (g.dead || e.vehicle !== pl.vehicle || e.force / Math.max(1, e.vehicle.spec.mass) < CRASH_SEV) return;
    if (g.time - this.lastCrashAt < 0.3) return;
    this.lastCrashAt = g.time;
    this.chainUntil = -1; this.chainCount = 0;
    let scattered = 0;
    const scatter = (p: Pickup) => {
      if (p.hidden) return;
      const dx = p.x - e.point.x, dz = p.z - e.point.z, d2 = dx * dx + dz * dz;
      if (d2 >= REPEL_RADIUS * REPEL_RADIUS || d2 < 0.25 || Math.abs(pl.position.y - p.y) >= 3) return;
      const d = Math.sqrt(d2), speed = 4 + 7 * (1 - d / REPEL_RADIUS);
      p.vx = (dx / d) * speed; p.vz = (dz / d) * speed;
      p.repelT = 2.2; p.inRange = false; p.lockPulse = 0;
      scattered++;
    };
    for (const p of this.pickups) scatter(p);
    for (const p of this.drops) scatter(p);
    if (scattered > 0) {
      (g as any).fx?.emit?.('dust', e.point, { count: 6, intensity: 0.6 });
      g.hud?.toast('CRASH!', 'pickups scattered', 1.2);
    }
  }

  private makePickup(kind: Kind, x: number, z: number, y: number, value: number, ammoKey: string, dynamic: boolean, rare = false): Pickup {
    const group = new THREE.Group();
    const icon = new THREE.Mesh(this.geos[kind], rare ? this.rareMat : this.mats[kind]);
    icon.position.y = 0.55;
    if (rare) icon.scale.setScalar(1.3);
    // L315: clone the per-kind ring material per pickup so a lock-on pulse can
    // brighten this ring alone (to full kind-colour opacity at swell) without
    // flashing every same-kind pickup sharing the template material.
    const ringMat = (rare ? this.rareRingMat : this.ringMats[kind]).clone();
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.48, 0.68, 24), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.06;
    group.add(icon, ring);
    group.position.set(x, y, z);
    this.game.gfx.scene.add(group);
    { const mk = markers(this.game); mk.adopt(icon); mk.adopt(ring); }
    return { kind, x, z, y, homeX: x, homeZ: z, value, ammoKey, group, icon, ring, ringMat, phase: Math.random() * Math.PI * 2, hidden: false, respawnAt: 0, vx: 0, vz: 0, repelT: 0, dynamic, expiresAt: dynamic ? this.game.time + DROP_LIFE_S : 0, rare, trailAt: 0, inRange: false, lockPulse: 0, lockPulseDur: 0.6, lastLockPulseAt: -10, pingBand: 0, stretch: 0, releaseT: -1, releaseFrom: 0, spin: 0, lockPingAt: -10 };
  }

  private seedStatic() {
    const R = rng(20261219);
    const kinds: Kind[] = [];
    const push = (k: Kind, n: number) => { for (let i = 0; i < n; i++) kinds.push(k); };
    push('cash', 12); push('health', 8); push('armor', 8); push('ammo', 8); push('wrench', 4); push('combo', 3);
    for (let i = kinds.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [kinds[i], kinds[j]] = [kinds[j], kinds[i]]; }
    const { PITCH, HALF, BLOCK, SIDEWALK } = City;
    const edge = BLOCK / 2 - SIDEWALK / 2; // centre of the outer sidewalk band
    let ammoSeen = 0;
    for (const kind of kinds) {
      const rare = kind === 'ammo' && ++ammoSeen % 4 === 0; // every 4th crate is a rare gold one
      const bi = Math.floor(R() * (2 * HALF)) - HALF;
      const bj = Math.floor(R() * (2 * HALF)) - HALF;
      const cx = (bi + 0.5) * PITCH, cz = (bj + 0.5) * PITCH;
      // Pick a random point along one of the four sidewalk edges of the block.
      const side = Math.floor(R() * 4), t = (R() - 0.5) * (BLOCK - SIDEWALK - 2);
      const x = side === 0 ? cx - edge : side === 1 ? cx + edge : cx + t;
      const z = side === 0 ? cz + t : side === 1 ? cz + t : side === 2 ? cz - edge : cz + edge;
      const ammo = kind === 'ammo' ? AMMO_CYCLE[this.ammoIdx++ % AMMO_CYCLE.length] : AMMO_CYCLE[0];
      const value = kind === 'cash' ? 75 + Math.floor(R() * 126) : kind === 'ammo' ? ammo.rounds : 0;
      this.pickups.push(this.makePickup(kind, x, z, 0.18, value, ammo.key, false, rare));
    }
  }

  /** True when any real weapon's reserve is below 25% of its starting load (Infinity reserves never count). */
  private static reducedMotion(): boolean {
    try {
      const rm = localStorage.getItem('havocbay-reduce-motion');
      return !!rm && rm !== '0' && rm !== 'false';
    } catch { return false; }
  }

  private lowOnAmmo(): boolean {
    const reserve = (this.game as any).weapons?.reserve as number[] | undefined;
    if (!reserve) return false;
    const starts = [150, 400, 48, 300, 12];
    for (let i = 1; i < reserve.length && i <= starts.length; i++) if (reserve[i] < starts[i - 1] * 0.25) return true;
    return false;
  }

  private drop(kind: Kind, x: number, z: number, value: number, rare = false, ammoKey = '') {
    if (this.drops.length >= MAX_DROPS) { const old = this.drops.shift()!; this.game.gfx.scene.remove(old.group); }
    this.drops.push(this.makePickup(kind, x, z, 0, value, ammoKey, true, rare));
  }

  /** Emit a rare-crate proximity ping, capped to one per 0.3 s across all rare crates
   *  (L322) so stacked gold crates crossing a band together cannot double-ping. */
  private rarePing(p: Pickup, threshold: number, distance: number): void {
    if (this.game.time - this.lastRarePingAt < 0.3) return;
    this.lastRarePingAt = this.game.time;
    this.game.bus.emit('ping', { kind: 'rare-ammo', threshold, distance, position: new THREE.Vector3(p.x, p.y + 0.55, p.z) });
  }

  private usable(p: Pickup): boolean {
    const pl = this.game.player;
    switch (p.kind) {
      case 'cash': return true;
      case 'health': return pl.health < 100;
      case 'armor': return pl.armor < 100;
      case 'ammo': return true;
      case 'combo': return true;
      case 'wrench': return !!pl.vehicle && !pl.vehicle.destroyed && pl.vehicle.health < 100;
    }
  }

  private collect(p: Pickup) {
    const g = this.game, pl = g.player, info = KIND_INFO[p.kind];
    // Capture before emitting: a 2X collected during a live window is a refresh, not a fresh boost.
    const comboRefreshed = p.kind === 'combo' && ((g as any).stunts?.isBoosted?.() ?? false);
    const comboChainNext = p.kind === 'combo' ? (comboRefreshed ? ((g as any).stunts?.boostChainCount?.() ?? 1) + 1 : 1) : undefined;
    // Chain magnet: a collect re-arms a 3 s window (9 m pull) and re-centres on this pickup,
    // so the next collect extends it again - a clean run chains, each collect feeding the next.
    const wasChaining = g.time < this.chainUntil;
    this.chainCount = wasChaining ? this.chainCount + 1 : 1;
    this.chainUntil = g.time + CHAIN_S;
    p.vx = 0; p.vz = 0; p.repelT = 0;
    (g as any).fx?.emit?.('sparks', new THREE.Vector3(p.x, p.y + 0.55, p.z), { count: this.chainCount > 1 ? 16 : 10, intensity: this.chainCount > 1 ? 1.1 : 0.7 });
    if (this.chainCount > 1) (g as any).floaters?.spawn(`CHAIN x${this.chainCount}`, new THREE.Vector3(p.x, p.y + 1, p.z), '#ffd700', 1.2);
    g.bus.emit('pickup', { kind: p.kind, position: new THREE.Vector3(p.x, p.y + 0.55, p.z), rare: p.rare, refreshed: comboRefreshed, chain: comboChainNext });
    switch (p.kind) {
      case 'cash': g.bus.emit('cash', { amount: p.value, reason: 'pickup' }); break;
      case 'health': pl.health = Math.min(100, pl.health + 40); break;
      case 'armor': pl.armor = Math.min(100, pl.armor + 50); break;
      case 'ammo':
        if (p.rare) { for (const a of AMMO_CYCLE) (g as any).weapons?.give(a.key, a.rounds); }
        else (g as any).weapons?.give(p.ammoKey, p.value);
        break;
      case 'wrench': if (pl.vehicle) pl.vehicle.health = 100; break;
      case 'combo': g.bus.emit('comboBoost', { duration: 15, refreshed: comboRefreshed }); break;
    }
    // L685: settle the magnet tumble/stretch on collect so a respawned static pickup starts upright, not mid-tumble.
    p.spin = 0; p.icon.rotation.x = 0; p.stretch = 0; p.releaseT = -1; p.releaseFrom = 0; p.inRange = false; p.lockPulse = 0; p.lockPulseDur = 0.6; p.lastLockPulseAt = -10;
    const comboChain = (g as any).stunts?.boostChainCount?.() as number | undefined;
    const small = p.kind === 'cash' ? `+$${p.value}` : p.kind === 'health' ? '+40 health' : p.kind === 'armor' ? '+50 armor' : p.kind === 'ammo' ? (p.rare ? 'ALL WEAPONS REFILLED' : `${p.ammoKey.toUpperCase()} +${p.value}`) : p.kind === 'combo' ? (comboRefreshed && (comboChain ?? 0) > 1 ? `2X REFRESHED x${comboChain} · 15s` : comboRefreshed ? '2X REFRESHED · 15s' : 'stunt combo x2 · 15s') : 'vehicle repaired';
    g.hud?.toast(p.rare ? 'RARE AMMO' : info.label, small, p.rare ? 2.2 : 1.4);
    g.shake = Math.max(g.shake, p.rare ? 0.02 : 0.012);
    if (p.dynamic) {
      const i = this.drops.indexOf(p);
      if (i >= 0) this.drops.splice(i, 1);
      g.gfx.scene.remove(p.group);
    } else {
      p.hidden = true; p.group.visible = false; p.respawnAt = g.time + RESPAWN_S;
    }
  }

  update(dt: number) {
    const g = this.game;
    if (g.dead) return;
    const pl = g.player;
    const radius = pl.vehicle ? 2.6 : 1.6;
    // L311: while a 2X window is live, remaining combo pickups beacon brighter so a refresh is worth hunting.
    const boosted = ((g as any).stunts?.isBoosted?.() ?? false);
    const rm = Pickups.reducedMotion();
    const beacon = 0.5 + 0.5 * Math.sin(g.time * 5);
    this.mats.combo.emissiveIntensity = boosted ? 1.7 + 1.4 * beacon : 1.7;
    const tick = (p: Pickup): boolean => { // returns false when the entry was removed
      if (p.hidden) {
        if (g.time >= p.respawnAt) { p.hidden = false; p.inRange = false; p.lockPulse = 0; p.lockPulseDur = 0.6; p.lastLockPulseAt = -10; p.pingBand = 0; p.stretch = 0; p.releaseT = -1; p.releaseFrom = 0; p.spin = 0; p.lockPingAt = -10; p.vx = 0; p.vz = 0; p.repelT = 0; p.icon.rotation.x = 0; p.x = p.homeX; p.z = p.homeZ; p.group.position.set(p.x, p.y, p.z); p.group.visible = true; }
        else return true;
      }
      if (p.dynamic && g.time >= p.expiresAt) { g.gfx.scene.remove(p.group); return false; }
      p.icon.rotation.y += dt * 2.4;
      p.icon.position.y = 0.55 + Math.sin(g.time * 2.2 + p.phase) * 0.14;
      const s = 1 + Math.sin(g.time * 3 + p.phase) * 0.14;
      p.ring.scale.set(s, s, 1);
      let dx = pl.position.x - p.x, dz = pl.position.z - p.z;
      let d2 = dx * dx + dz * dz;
      let magnetised = false;
      // Crash repel: impulse velocity decays, then the pickup springs back home. Magnet is off while repelled.
      if (p.repelT > 0) {
        p.repelT -= dt;
        if (p.vx * p.vx + p.vz * p.vz > 0.25) {
          p.x += p.vx * dt; p.z += p.vz * dt;
          const decay = Math.max(0, 1 - dt * 3); p.vx *= decay; p.vz *= decay;
        } else {
          const hx = p.homeX - p.x, hz = p.homeZ - p.z;
          if (hx * hx + hz * hz > 0.01) { const k = Math.min(1, dt * 1.5); p.x += hx * k; p.z += hz * k; }
        }
        p.group.position.set(p.x, p.y, p.z);
        dx = pl.position.x - p.x; dz = pl.position.z - p.z; d2 = dx * dx + dz * dz;
      }
      const magR = g.time < this.chainUntil ? CHAIN_RADIUS : 4; // chain window: 9 m pull, else base 4 m
      const near4 = d2 < 16 && Math.abs(pl.position.y - p.y) < 3; // within 4 m, any radius band
      const inMagnetRange = near4 && d2 > radius * radius && this.usable(p);
      if (inMagnetRange && !p.inRange) {
        // L687: a re-entry within 2 s of the last swell gets a shorter 0.3 s swell
        // (same per-kind ring colour via ringMat) instead of the full 0.6 s pulse.
        p.lockPulseDur = p.lastLockPulseAt >= 0 && g.time - p.lastLockPulseAt <= 2 ? 0.3 : 0.6;
        p.lockPulse = p.lockPulseDur;
        p.lastLockPulseAt = g.time;
        // L314: chime with the ring pulse, edge-triggered and throttled per pickup so
        // boundary flicker (in/out each frame) cannot spam the ping hook.
        if (g.time - p.lockPingAt >= 1) {
          p.lockPingAt = g.time;
          g.bus.emit('ping', { kind: `magnet-${p.kind}`, threshold: 4, distance: Math.sqrt(d2), position: new THREE.Vector3(p.x, p.y + 0.55, p.z) });
        }
      }
      p.inRange = inMagnetRange;
      if (p.lockPulse > 0) p.lockPulse = Math.max(0, p.lockPulse - dt);
      // Magnet: usable pickups within 4 m drift toward the player (faster as they close in);
      // during a chain window the pull reaches 9 m and is stronger, so neighbours fly in too.
      if (d2 < magR * magR && d2 > radius * radius && p.repelT <= 0 && Math.abs(pl.position.y - p.y) < 3 && this.usable(p)) {
        magnetised = true;
        const d = Math.sqrt(d2);
        const step = Math.min(d, (magR > 4 ? 7 + 6 * (1 - d / magR) : 4 + 4 * (1 - d / 4)) * dt);
        p.x += (dx / d) * step; p.z += (dz / d) * step;
        p.group.position.set(p.x, p.y, p.z);
        if (g.time >= p.trailAt) {
          p.trailAt = g.time + 0.06;
          const fx = (g as any).fx;
          this._trail.set(p.x, p.y + 0.55, p.z);
          const color = p.rare ? 0xffd700 : KIND_TRAIL[p.kind]; // rare crates stay gold, matching their blip
          fx?.emit?.('sparks', this._trail, { count: 1, intensity: 0.25, color });
          fx?.emit?.('dust', this._trail, { count: 1, intensity: 0.3, color });
        }
        dx = pl.position.x - p.x; dz = pl.position.z - p.z; d2 = dx * dx + dz * dz;
        // Stretch toward the player (local +Z faces them) so the pull reads in silhouette.
        const close = 1 - Math.min(1, Math.sqrt(d2) / magR);
        p.stretch = close; p.releaseT = -1; p.releaseFrom = 0;
        p.icon.rotation.y = Math.atan2(dx, dz);
        p.spin += rm ? dt * 2.4 : dt * 2.4 * (1 + Math.min(1, (close * magR) / (magR - radius)));
        if (p.spin >= Math.PI * 2) p.spin -= Math.PI * 2;
        p.icon.rotation.x = p.spin;
        p.icon.scale.set(1 - 0.25 * close, 1, 1 + 0.55 * close);
      } else if (p.stretch > 0) { // L312: ease the stretch back over ~0.2 s instead of snapping
        if (rm) { // L669: no spring motion for vestibular-sensitive players
          p.stretch = 0; p.releaseT = -1; p.releaseFrom = 0;
          p.icon.scale.set(1, 1, 1);
        } else {
        if (p.releaseT < 0) { p.releaseFrom = p.stretch; p.releaseT = 0; }
        p.releaseT += dt;
        const t = Math.min(1, p.releaseT / 0.2);
        p.stretch = p.releaseFrom * (1 - t) * (1 - t);
        if (t >= 1) { p.stretch = 0; p.releaseT = -1; p.releaseFrom = 0; }
        p.icon.scale.set(1 - 0.25 * p.stretch, 1, 1 + 0.55 * p.stretch);
        }
      } else p.icon.scale.setScalar(1);
      if (!magnetised && p.spin > 0) {
        p.spin *= Math.max(0, 1 - dt * 8);
        if (p.spin < 0.01) p.spin = 0;
        p.icon.rotation.x = p.spin;
      }
      if (boosted && p.kind === 'combo') { // L311 beacon: grow icon + ring in sync with the shared gold pulse
        const bp = 0.5 + 0.5 * Math.sin(g.time * 5 + p.phase);
        p.icon.scale.multiplyScalar(1 + 0.35 * bp);
        p.ring.scale.x *= 1 + 0.55 * bp; p.ring.scale.y *= 1 + 0.55 * bp;
      }
      if (p.rare) { // proximity ping: icon/ring pulse harder as the player closes in (<50 m); 75 m band is the soft first warning (L323)
        const dist = Math.sqrt(d2);
        const band = dist <= 25 ? 3 : dist <= 50 ? 2 : dist <= 75 ? 1 : 0;
        if (band > p.pingBand) { // inward crossing only; outward resets the band so re-approach re-pings
          if (p.pingBand < 1 && band >= 1) this.rarePing(p, 75, dist);
          if (p.pingBand < 2 && band >= 2) this.rarePing(p, 50, dist);
          if (p.pingBand < 3 && band >= 3) this.rarePing(p, 25, dist);
        }
        p.pingBand = band;
        const prox = d2 < 2500 ? 1 - dist / 50 : 0;
        const pulse = 0.5 + 0.5 * Math.sin(g.time * (3 + 6 * prox) + p.phase);
        if (magnetised || p.stretch > 0) p.icon.scale.multiplyScalar(1.3 * (1 + 0.25 * prox * pulse));
        else p.icon.scale.setScalar(1.3 * (1 + 0.25 * prox * pulse));
        const rs = (1 + Math.sin(g.time * 3 + p.phase) * 0.14) * (1 + 0.5 * prox * pulse);
        p.ring.scale.set(rs, rs, 1);
      }
      if (p.lockPulse > 0 && this.usable(p)) { // one swell on entering magnet range: ring expands, lifts and brightens to full kind colour, then settles
        const env = Math.sin(Math.PI * (1 - p.lockPulse / p.lockPulseDur));
        p.ring.scale.x *= 1 + 0.9 * env; p.ring.scale.y *= 1 + 0.9 * env;
        p.ring.position.y = 0.06 + 0.12 * env;
        p.ringMat.color.setHex(p.rare ? 0xffd700 : this.ringMats[p.kind].color.getHex());
        p.ringMat.opacity = 0.75 + 0.35 * env; // 1.0 at full swell, in this pickup's kind colour
      } else {
        p.ring.position.y = 0.06;
        if (near4 && !this.usable(p)) { // L688: full health/armor or a sound vehicle — dim grey, never swell, so lock-on only promises collectable pickups
          p.ringMat.color.setHex(0x777777);
          p.ringMat.opacity = 0.3;
        } else {
          // L311 beacon (per-pickup now, so it cannot fight a lock-on swell) / base opacity.
          p.ringMat.color.setHex(p.rare ? 0xffd700 : this.ringMats[p.kind].color.getHex());
          p.ringMat.opacity = boosted && p.kind === 'combo' ? 0.6 + 0.4 * beacon : 0.75;
        }
      }
      if (d2 < 150 * 150 && Math.abs(pl.position.y - p.y) < 3) {
        let color = p.rare ? '#ffd700' : KIND_INFO[p.kind].blip;
        if (p.rare && d2 < 2500) { // blip flashes dim/bright; faster and brighter the closer the player gets
          const prox = 1 - Math.sqrt(d2) / 50;
          color = Math.sin(g.time * (3 + 6 * prox) + p.phase) > 0
            ? prox > 0.6 ? '#fff6b0' : prox > 0.3 ? '#ffd700' : '#e6b800'
            : prox > 0.6 ? '#ffd700' : '#7a5c00';
        } else if (p.rare && d2 < 5625) { // L705: 50-75 m first-ping band — dimmer gold (slow pulse), brightening at 50 m via the branch above
          color = Math.sin(g.time * 2 + p.phase) > 0 ? '#a67c00' : '#6b5200';
        }
        g.frameBlips.push({ x: p.x, z: p.z, color });
      }
      if (d2 < radius * radius && Math.abs(pl.position.y - p.y) < 3 && this.usable(p)) this.collect(p);
      return true;
    };
    for (const p of this.pickups) tick(p);
    for (let i = this.drops.length - 1; i >= 0; i--) if (!tick(this.drops[i])) this.drops.splice(i, 1);
  }
}
