/**
 * S636 [B1] - Business Raids: rivals come for the front.
 *
 * Every in-game day (forward 06:00 crossing only) one random owned front
 * gets a raid warning: a toast and a frame blip. Three marked rivals
 * (CharacterModel, at most 3 pooled) loiter outside the door. Arrive
 * within 180 s and hold to work 2 s on each rival to drive them off.
 * Clearing all three pays PAY.job and keeps the front's income; missing
 * the timer loses one day's income from the front's stash (no star:
 * the player is the victim here). Distinct from Businesses' gunman
 * raids and BusinessGuard's guard shift: these are doorstep rivals to
 * work off one by one. One blip, one ring batch, idle when no raid.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

interface FrontDef { id: string; name: string; dx: number; dz: number; income: number; }

const DEFS: FrontDef[] = [
  { id: 'laundromat', name: 'Tide & Spin Laundromat', dx: -142, dz: 93, income: 700 },
  { id: 'carwash', name: 'Spray & Repair Car Wash', dx: 88.4, dz: 41, income: 900 },
  { id: 'arcade', name: 'Pixel & Pixels Arcade', dx: 115, dz: -123, income: 1300 },
  { id: 'bowling', name: 'Strike & Gutter Bowling', dx: -123, dz: 131, income: 1250 },
  { id: 'cinema', name: 'Rialto Cinema', dx: 205, dz: -33, income: 1650 },
  { id: 'club', name: 'Club Marea', dx: -141, dz: 1918, income: 1700 },
];

const RAID_S = 180;
const RIVAL_COUNT = 3;
const HOLD_S = 2;
const NEAR_M = 180; // rival animation / ring work only inside this

interface Rival {
  model: CharacterModel;
  x: number; z: number;
  alive: boolean; // still a target (hold offer available)
  leaving: boolean;
  leaveT: number;
  seed: number;
}

export class BusinessRaids implements System {
  private group = new THREE.Group();
  private defs: FrontDef[] = DEFS.map((d) => ({ ...d }));
  private owned = new Set<string>();
  private rings: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private refreshT = 0;
  private prevTod = 0;
  private lastDay = -1e9;
  private raid: { def: FrontDef; left: number; cleared: number } | null = null;
  private rivals: Rival[] = [];
  private blip = { x: 0, z: 0, color: '#ff3344', size: 14 };
  private m4 = new THREE.Matrix4();
  private tmpColor = new THREE.Color();
  private tmpV = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).businessRaids = this;
    this.group.name = 'business-raids';
    this.game.gfx.scene.add(this.group);
    this.prevTod = this.game.gfx.timeOfDay;
    // Index 0 = door ring, 1..3 = one ring per rival.
    this.rings = inst.batch('ring', RIVAL_COUNT + 1, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2) });
    this.rings.count = 0;
    this.rings.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.refreshOwned();
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.raid) this.endRaid(false, 'You went down'); });
  }

  // ------------------------------------------------------------ owned fronts
  private refreshOwned(): void {
    const next = new Set<string>();
    let synced = false;
    try {
      const b = (this.game as any).businesses;
      if (Array.isArray(b?.defs)) {
        for (const d of b.defs) {
          const mine = this.defs.find((x) => x.id === d.id);
          if (mine && typeof d.dx === 'number' && typeof d.dz === 'number' && typeof d.income === 'number') {
            mine.dx = d.dx; mine.dz = d.dz; mine.income = d.income; synced = true;
          }
        }
      }
      const owned = b?.owned as Map<string, unknown> | undefined;
      if (owned && typeof owned.has === 'function') { for (const id of owned.keys()) next.add(id); synced = true; }
    } catch { /* fall through to profile */ }
    if (!synced) {
      try {
        const raw = (this.game as any).profile?.get('business', 'owned', {}) as Record<string, unknown> | undefined;
        if (raw && typeof raw === 'object') for (const id of Object.keys(raw)) next.add(id);
      } catch { /* no owned fronts known */ }
    }
    this.owned = next;
  }

  private ownedDefs(): FrontDef[] { return this.defs.filter((d) => this.owned.has(d.id)); }

  // ------------------------------------------------------------------- raid
  private startRaid(def: FrontDef): void {
    if (this.raid) return;
    this.raid = { def, left: RAID_S, cleared: 0 };
    for (let i = 0; i < RIVAL_COUNT; i++) {
      const ang = (i / RIVAL_COUNT) * Math.PI * 2 + 0.5 + Math.random() * 0.3;
      const r = 9 + Math.random() * 4;
      const x = def.dx + Math.cos(ang) * r, z = def.dz + Math.sin(ang) * r;
      const female = Math.random() < 0.4;
      const model = new CharacterModel(female ? MODELS.woman : MODELS.man);
      model.applyLook(randomLook('gang', female, () => 0.1 + Math.random() * 0.8));
      model.object.position.set(x, 0, z);
      model.object.rotation.y = Math.atan2(def.dx - x, def.dz - z);
      model.whenReady.then(() => { if (!this.disposed) model.play('idle', 0); }).catch(() => {});
      this.group.add(model.object);
      this.rivals.push({ model, x, z, alive: true, leaving: false, leaveT: 0, seed: Math.random() * Math.PI * 2 });
    }
    this.game.hud.toast('RIVALS AT YOUR FRONT!', `${def.name} - ${RIVAL_COUNT} rivals outside, get there in ${RAID_S} s`);
    this.game.bus.emit('mission', { kind: 'start', id: 'business-raids', text: `Rivals at ${def.name} - drive them off` });
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.tmpV.set(def.dx, 1, def.dz) });
  }

  private clearRival(r: Rival): void {
    if (!r.alive || !this.raid) return;
    r.alive = false;
    r.leaving = true;
    r.leaveT = 1.6;
    try { r.model.play('run', 0); } catch { /* not ready yet */ }
    if (this.raid) this.raid.cleared++;
    (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.5, position: this.tmpV.set(r.x, 1, r.z) });
    this.game.hud.toast('RIVAL DRIVEN OFF', `${this.raid ? this.raid.cleared : 0} of ${RIVAL_COUNT} cleared - ${RIVAL_COUNT - (this.raid ? this.raid.cleared : 0)} to go`);
    if (this.raid && this.raid.cleared >= RIVAL_COUNT) this.endRaid(true, 'All rivals cleared');
  }

  /** Take one day's income out of the front's stash. Returns dollars lost. */
  private deductDayIncome(def: FrontDef): number {
    try {
      const b = (this.game as any).businesses;
      const st = b?.owned?.get?.(def.id) as { stash?: number } | undefined;
      if (st && typeof st.stash === 'number' && st.stash > 0) {
        const lost = Math.min(st.stash, def.income);
        st.stash -= lost;
        b.save?.();
        return lost;
      }
    } catch { /* stash unreadable: heat still applies */ }
    return 0;
  }

  private endRaid(win: boolean, why: string): void {
    const raid = this.raid;
    if (!raid) return;
    this.raid = null;
    for (const r of this.rivals) { r.alive = false; r.leaving = false; this.group.remove(r.model.object); }
    this.rivals.length = 0;
    this.rings.count = 0;
    this.rings.visible = false;
    this.setHud('');
    const def = raid.def;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: `business-raids:${def.id}` });
      this.game.bus.emit('mission', { kind: 'pass', id: 'business-raids' });
      this.game.hud.toast('FRONT HELD!', `${def.name} - +${PAY.job} dollars, today's income kept`);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.tmpV.set(def.dx, 1, def.dz) });
    } else {
      const lost = this.deductDayIncome(def);
      this.game.bus.emit('mission', { kind: 'fail', id: 'business-raids' });
      this.game.hud.toast('FRONT OVERRUN', lost > 0
        ? `${why} - lost ${lost} dollars of today's income at ${def.name}`
        : `${why} - a day's income lost at ${def.name}`);
    }
  }

  private newDay(): void {
    if (this.raid || this.disposed) return;
    // Do not pile on top of Businesses' own gunman raid.
    try { if (this.game.feature('Businesses') && (this.game as any).businesses?.debug?.().raid) return; } catch { /* optional */ }
    const fronts = this.ownedDefs();
    if (!fronts.length) return;
    this.startRaid(fronts[Math.floor(Math.random() * fronts.length)]);
  }

  // ------------------------------------------------------------------- HUD
  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  // ---------------------------------------------------------------- update
  update(dt: number): void {
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod < 6 && tod >= 6 && tod - this.prevTod < 2 && this.game.time - this.lastDay > 300) {
      this.lastDay = this.game.time;
      this.newDay();
    }
    this.prevTod = tod;

    this.refreshT -= dt;
    if (this.refreshT <= 0) { this.refreshT = 0.5; this.refreshOwned(); }

    if (!this.raid) { this.setHud(''); return; } // idle: no blip, no rings, no work

    const raid = this.raid;
    const def = raid.def;
    this.blip.x = def.dx; this.blip.z = def.dz;
    this.game.frameBlips.push(this.blip);

    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - def.dx, cam.z - def.dz) < NEAR_M;
    const pulse = 1 + Math.sin(this.game.time * 5) * 0.06;
    this.rings.visible = true;
    this.rings.count = RIVAL_COUNT + 1;
    this.rings.setMatrixAt(0, this.m4.makeTranslation(def.dx, 0.06, def.dz));
    this.rings.setColorAt(0, this.tmpColor.set(0xff3344));
    for (let i = 0; i < this.rivals.length; i++) {
      const r = this.rivals[i];
      this.rings.setMatrixAt(i + 1, this.m4.makeTranslation(r.x, 0.06, r.z));
      this.rings.setColorAt(i + 1, this.tmpColor.set(r.alive ? 0xff5533 : 0x3cdc5a));
    }

    const p = this.game.player;
    const interact = (this.game as any).interact;
    if (p && !p.vehicle && !this.game.dead && interact?.offer) {
      for (let i = 0; i < this.rivals.length; i++) {
        const r = this.rivals[i];
        if (!r.alive) continue;
        const d2 = (p.position.x - r.x) ** 2 + (p.position.z - r.z) ** 2;
        if (d2 > 25) continue; // within 5 m of this rival
        interact.offer({
          id: `business-raids-rival-${i}`, x: r.x, y: 1, z: r.z, r: 5, priority: 9, hold: HOLD_S,
          label: `HOLD TO DRIVE OFF RIVAL - ${raid.cleared}/${RIVAL_COUNT} cleared`,
          act: () => this.clearRival(r),
        });
      }
    }

    if (camNear) {
      for (const r of this.rivals) {
        if (r.leaving) {
          const dx = r.x - def.dx, dz = r.z - def.dz;
          const d = Math.hypot(dx, dz) || 1;
          r.x += (dx / d) * 3.5 * dt; r.z += (dz / d) * 3.5 * dt;
          r.model.object.position.set(r.x, 0, r.z);
          r.model.object.rotation.y = Math.atan2(dx, dz);
          r.leaveT -= dt;
          r.model.update(dt);
          if (r.leaveT <= 0) this.group.remove(r.model.object);
        } else if (r.alive) {
          // Linger at the door, facing it, swaying a little.
          r.model.object.position.set(r.x + Math.sin(this.game.time * 0.8 + r.seed) * 0.12, 0, r.z);
          r.model.object.rotation.y = Math.atan2(def.dx - r.x, def.dz - r.z);
          r.model.update(dt);
        }
      }
    }

    raid.left -= dt;
    const dist = p ? Math.round(Math.hypot(p.position.x - def.dx, p.position.z - def.dz)) : 0;
    this.setHud(`${def.name.toUpperCase()} RAID - ${Math.ceil(Math.max(0, raid.left))} s - cleared ${raid.cleared}/${RIVAL_COUNT} - ${dist} m away`);
    if (raid.left <= 0) this.endRaid(false, 'The rivals broke in');
  }

  busy(): boolean { return !!this.raid; }

  debug() {
    return {
      active: !!this.raid,
      visible: this.group.visible,
      raid: this.raid ? this.raid.def.id : '',
      left: this.raid ? Math.ceil(Math.max(0, this.raid.left)) : 0,
      cleared: this.raid ? this.raid.cleared : 0,
      rivals: this.rivals.filter((r) => r.alive).length,
      fronts: this.owned.size,
    };
  }

  dispose(): void {
    this.disposed = true;
    for (const r of this.rivals) this.group.remove(r.model.object);
    this.rivals.length = 0;
    this.raid = null;
    this.rings.dispose();
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).businessRaids;
  }
}
