/**
 * S442 [B1] - Front Businesses: buy a laundromat, a car wash, an arcade, a
 * bowling alley, a cinema or Club Marea, then live off the daily takings.
 *
 * Six fronts are located through game.venues.list() (name match, with the
 * room documents' block centres as fallbacks). Each unowned front offers a
 * FOR SALE sign; owned fronts accrue one day of income at 06:00 into a
 * stash capped at three days, collectable in person. Every owned front
 * has a 12% daily chance of a gunman raid: hold the door for three minutes
 * for a PAY.gig bonus, or lose that day's stash. State lives in the
 * game.profile `business` namespace. One InstancedMesh for the gold OWNED
 * neon signs and one for the FOR SALE boards: 2 draws, daily logic only.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { PAY } from './Bank';
import { Actors, type Gunman } from '../missions/Actors';
import { TargetRegistry } from '../missions/Targets';

interface BizDef {
  id: string;
  name: string;
  match: string[];
  cx: number;
  cz: number;
  dx: number; // door approach point (fallback, from the room docs)
  dz: number;
  price: number;
  income: number;
}

interface OwnedState { stash: number; lastDay: number; raidDay: number; }

const DEFS: BizDef[] = [
  { id: 'laundromat', name: 'Tide & Spin Laundromat', match: ['laundromat'], cx: -142, cz: 101, dx: -142, dz: 93, price: PAY.big * 4, income: 700 },
  { id: 'carwash', name: 'Spray & Repair Car Wash', match: ['car wash', 'carwash', 'respray'], cx: 88.4, cz: 41, dx: 88.4, dz: 41, price: PAY.big * 5, income: 900 },
  { id: 'arcade', name: 'Pixel & Pixels Arcade', match: ['arcade'], cx: 123, cz: -123, dx: 115, dz: -123, price: PAY.heist * 2, income: 1300 },
  { id: 'bowling', name: 'Strike & Gutter Bowling', match: ['strike', 'bowling'], cx: -123, cz: 123, dx: -123, dz: 131, price: PAY.heist * 2, income: 1250 },
  { id: 'cinema', name: 'Rialto Cinema', match: ['rialto', 'cinema'], cx: 205, cz: -41, dx: 205, dz: -33, price: PAY.heist * 3, income: 1650 },
  { id: 'club', name: 'Club Marea', match: ['club marea', 'marea'], cx: -128, cz: 1918, dx: -141, dz: 1918, price: PAY.heist * 3, income: 1700 },
];

const STASH_DAYS = 3;
const RAID_CHANCE = 0.12;
const RAID_TIME = 180;
const NS = 'business';

export class Businesses implements System {
  private game: Game;
  private defs: BizDef[] = DEFS.map((d) => ({ ...d }));
  private owned = new Map<string, OwnedState>();
  private actors: Actors;
  private prevTod: number;
  private daySeq = 0;
  private raid: { def: BizDef; gunmen: Gunman[]; left: number } | null = null;
  private resolveTimer = 0;
  private resolved = false;
  private dirty = true;
  private group = new THREE.Group();
  private ownedMesh!: THREE.InstancedMesh;
  private saleMesh!: THREE.InstancedMesh;
  private dummy = new THREE.Object3D();
  private blipTimer = 0;

  constructor(game: Game) {
    this.game = game;
    (game as any).businesses = this;
    this.prevTod = game.gfx.timeOfDay;
    if (!(game as any).targets) (game as any).targets = new TargetRegistry();
    this.actors = new Actors(game, (game as any).targets);
    this.load();
    this.buildSigns();
    this.group.name = 'businesses';
    game.gfx.scene.add(this.group);
    this.rebuildSigns();
    game.bus.on('playerDied', () => { if (this.raid) this.endRaid(false, 'You went down'); });
  }

  // ------------------------------------------------------------------ state
  private load(): void {
    try {
      const d = (this.game as any).profile?.get(NS, 'owned', {}) as Record<string, OwnedState> | undefined;
      if (d && typeof d === 'object') for (const def of DEFS) {
        const s = d[def.id];
        if (s && typeof s.stash === 'number' && Number.isFinite(s.stash)) {
          this.owned.set(def.id, { stash: Math.max(0, Math.floor(s.stash)), lastDay: Math.floor(s.lastDay ?? -1), raidDay: Math.floor(s.raidDay ?? -99) });
        }
      }
    } catch { /* profile optional: start unowned */ }
  }

  private save(): void {
    try {
      const out: Record<string, OwnedState> = {};
      for (const [k, v] of this.owned) out[k] = { ...v };
      (this.game as any).profile?.set?.(NS, 'owned', out);
    } catch { /* keep playing */ }
  }

  private def(id: string): BizDef | undefined { return this.defs.find((d) => d.id === id); }

  // ------------------------------------------------------- venue resolution
  private resolveVenues(): boolean {
    const list = (this.game as any).venues?.list?.() as Array<{ name: string; cx: number; cz: number }> | undefined;
    if (!list || !list.length) return false;
    let changed = false;
    for (const def of this.defs) {
      if (def.id === 'carwash' && !def.match.some((m) => list.some((v) => v.name.toLowerCase().includes(m)))) continue;
      const hit = list.find((v) => def.match.some((m) => v.name.toLowerCase().includes(m)));
      if (hit && (hit.cx !== def.cx || hit.cz !== def.cz)) {
        const ox = def.dx - def.cx, oz = def.dz - def.cz; // keep the door offset
        def.cx = hit.cx; def.cz = hit.cz; def.dx = hit.cx + ox; def.dz = hit.cz + oz;
        changed = true;
      }
    }
    if (changed) this.dirty = true;
    return true;
  }

  // ------------------------------------------------------------------ signs
  private buildSigns(): void {
    const ownedGeo = new THREE.BoxGeometry(2.6, 0.55, 0.15);
    const saleGeo = new THREE.BoxGeometry(2.6, 0.55, 0.15);
    this.ownedMesh = new THREE.InstancedMesh(ownedGeo, new THREE.MeshBasicMaterial({ color: 0xffd23f }), DEFS.length);
    this.saleMesh = new THREE.InstancedMesh(saleGeo, new THREE.MeshBasicMaterial({ color: 0x39c8ff }), DEFS.length);
    for (const m of [this.ownedMesh, this.saleMesh]) {
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.castShadow = false; m.receiveShadow = false; m.matrixAutoUpdate = false;
      m.count = 0; this.group.add(m);
    }
  }

  private rebuildSigns(): void {
    if (!this.dirty) return;
    this.dirty = false;
    let oi = 0, si = 0;
    for (const def of this.defs) {
      const yaw = Math.atan2(def.cx - def.dx, def.cz - def.dz); // face the door
      this.dummy.rotation.set(0, yaw, 0);
      this.dummy.position.set(def.dx, 3.1, def.dz);
      this.dummy.scale.set(1, 1, 1);
      if (this.owned.has(def.id)) {
        this.dummy.updateMatrix();
        this.ownedMesh.setMatrixAt(oi++, this.dummy.matrix);
      } else {
        this.dummy.updateMatrix();
        this.saleMesh.setMatrixAt(si++, this.dummy.matrix);
      }
    }
    this.ownedMesh.count = oi;
    this.saleMesh.count = si;
    this.ownedMesh.instanceMatrix.needsUpdate = true;
    this.saleMesh.instanceMatrix.needsUpdate = true;
    this.ownedMesh.visible = oi > 0;
    this.saleMesh.visible = si > 0;
  }

  // ------------------------------------------------------------------- buy
  private buy(def: BizDef): void {
    const p = this.game.player;
    if (p.cash < def.price) {
      this.game.hud.toast('NOT ENOUGH CASH', `${def.name} costs ${def.price} dollars - you have ${Math.floor(p.cash)}`);
      return;
    }
    this.game.bus.emit('cash', { amount: -def.price, reason: `business:${def.id}` });
    this.owned.set(def.id, { stash: 0, lastDay: this.daySeq, raidDay: -99 });
    this.save(); this.dirty = true;
    this.game.hud.toast('YOU OWN IT NOW', `${def.name} - ${def.income} dollars a day, collectable at the door`);
  }

  private collect(def: BizDef): void {
    const st = this.owned.get(def.id);
    if (!st || st.stash <= 0) return;
    const amt = st.stash;
    st.stash = 0;
    this.save();
    this.game.bus.emit('cash', { amount: amt, reason: `business:${def.id}` });
    this.game.hud.toast('STASH COLLECTED', `${def.name} - +${amt} dollars`);
  }

  // ------------------------------------------------------------------ raids
  private startRaid(def: BizDef): void {
    if (this.raid) return;
    const n = 6 + Math.floor(Math.random() * 5); // 6-10 gunmen
    const gunmen: Gunman[] = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.3;
      const r = 12 + Math.random() * 6;
      gunmen.push(this.actors.spawnGunman(def.dx + Math.cos(a) * r, def.dz + Math.sin(a) * r, { tint: 0x7a1a1a, range: 55, accuracy: 0.32 }));
    }
    this.raid = { def, gunmen, left: RAID_TIME };
    (this.game as any).waypoint = { x: def.dx, z: def.dz };
    this.game.hud.toast('RAID AT YOUR FRONT!', `${def.name} - hold the door for ${RAID_TIME} s`);
  }

  private endRaid(win: boolean, why: string): void {
    const r = this.raid;
    if (!r) return;
    this.raid = null;
    (this.game as any).waypoint = undefined;
    for (const gm of r.gunmen) { try { this.actors.despawnGunman(gm); } catch { /* already gone */ } }
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: `business-raid:${r.def.id}` });
      this.game.hud.toast('FRONT HELD', `${r.def.name} - +${PAY.gig} dollars, stash safe`);
    } else {
      const st = this.owned.get(r.def.id);
      if (st && st.stash > 0) {
        const lost = Math.min(st.stash, r.def.income);
        st.stash -= lost;
        this.save();
        this.game.hud.toast('FRONT OVERRUN', `${why} - lost ${lost} dollars of stash at ${r.def.name}`);
      } else this.game.hud.toast('RAID FAILED', `${why} - ${r.def.name}`);
    }
  }

  // ------------------------------------------------------------------- day
  private newDay(): void {
    this.daySeq++;
    for (const def of this.defs) {
      const st = this.owned.get(def.id);
      if (!st) continue;
      st.lastDay = this.daySeq;
      st.stash = Math.min(def.income * STASH_DAYS, st.stash + def.income);
      if (st.raidDay !== this.daySeq && Math.random() < RAID_CHANCE && !this.raid) {
        const p = this.game.player.position;
        if (Math.hypot(p.x - def.dx, p.z - def.dz) < 1000) {
          st.raidDay = this.daySeq;
          this.startRaid(def);
        }
      }
    }
    this.save();
  }

  // ---------------------------------------------------------------- update
  update(dt: number): void {
    const tod = this.game.gfx.timeOfDay;
    // Forward 06:00 crossing only, so showreel clock jumps do not farm days.
    if (this.prevTod < 6 && tod >= 6 && tod - this.prevTod < 2) this.newDay();
    this.prevTod = tod;

    this.resolveTimer -= dt;
    if (this.resolveTimer <= 0) {
      this.resolveTimer = 2;
      if (!this.resolved && this.resolveVenues()) this.resolved = true;
    }

    const p = this.game.player;
    if (p) {
      for (const def of this.defs) {
        const dx = p.position.x - def.dx, dz = p.position.z - def.dz;
        if (dx * dx + dz * dz > 16) continue; // only offer within 4 m
        const st = this.owned.get(def.id);
        const interact = (this.game as any).interact;
        if (!interact?.offer) continue;
        if (!st) interact.offer({ id: `business-${def.id}`, x: def.dx, y: 0, z: def.dz, r: 4, priority: 5,
          label: `BUY ${def.name.toUpperCase()} - ${def.price} dollars (${def.income}/day)`, act: () => this.buy(def) });
        else if (st.stash > 0) interact.offer({ id: `business-${def.id}`, x: def.dx, y: 0, z: def.dz, r: 4, priority: 5,
          label: `COLLECT STASH - ${def.name.toUpperCase()} - ${st.stash} dollars`, act: () => this.collect(def) });
        else interact.offer({ id: `business-${def.id}`, x: def.dx, y: 0, z: def.dz, r: 4, priority: 5,
          label: `YOUR ${def.name.toUpperCase()} - stash empty`, act: () => this.game.hud.toast(def.name, `Next takings at 06:00 - ${def.income} dollars a day`) });
      }
    }

    if (this.raid) {
      this.actors.update(dt);
      this.raid.left -= dt;
      if (!this.raid.gunmen.some((g) => g.alive)) this.endRaid(true, 'cleared');
      else if (this.raid.left <= 0) this.endRaid(false, 'The raiders broke through');
      else {
        this.blipTimer -= dt;
        if (this.blipTimer <= 0) {
          this.blipTimer = 1;
          this.game.frameBlips.push({ x: this.raid.def.dx, z: this.raid.def.dz, color: '#ff3344', size: 14 });
        }
      }
    }
    this.rebuildSigns();
  }

  debug() {
    let stash = 0;
    for (const st of this.owned.values()) stash += st.stash;
    return { active: true, visible: this.ownedMesh.visible || this.saleMesh.visible, owned: this.owned.size, stash,
      raid: this.raid ? this.raid.def.id : '', day: this.daySeq, fronts: this.defs.length };
  }
}
