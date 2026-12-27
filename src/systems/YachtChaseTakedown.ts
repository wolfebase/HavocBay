/**
 * S902 - Yacht Chase Takedown: board it, loot it, leave it burning.
 * Off Sunset Shore (262, 760), 19:00-24:00, start from the shore ring (or
 * from a boat, vehicleOk). A rival yacht (real Boat, driver 'ai') runs a
 * 3-buoy loop at about 12 m/s. Ram it or match its wake alongside to slow
 * it (its ai is parked, so it coasts to a stop), then hold 2 s alongside to
 * board: each bag pays PAY.petty, three bags pay PAY.score and set the
 * yacht alight. A gunner ped on deck shoves you off once per bag.
 * Boats has no public spawn/enter API, so boats are created directly with
 * the Boat class and pushed into Boats.boats (Boats.fixedUpdate drives any
 * Boat with driver 'ai' + an ai course, and boards any boat with KeyF).
 * Perf: at most 2 boats, one ped, one blip, idle outside hours / > 400 m.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { Boat, BOAT_DEFS, SEA_Y } from '../entities/Boat';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 262, CZ = 760;
const FAR = 400, DURATION = 240, BOARD_HOLD = 2, SLOW_TIME = 9;
const BUOY_OFF: [number, number][] = [[0, 0], [-105, 55], [95, -45]];
const BAG_LOCAL: [number, number, number][] = [[0, 1.15, 3.2], [1.6, 1.15, -1.5], [-1.6, 1.15, -3.4]];

export class YachtChaseTakedown implements System {
  static anchor = { x: CX, z: CZ, r: 100 };
  private group = new THREE.Group();
  private buoys!: InstBatch;
  private cones: InstHandle[] = [];
  private startRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5533', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private bags = 0;
  private rival: Boat | null = null;
  private mine: Boat | null = null;
  private course: THREE.Vector2[] = [];
  private savedAi: { pts: THREE.Vector2[]; i: number } | null = null;
  private slowedUntil = -1;
  private ramCd = 0;
  private boardCd = 0;
  private gunner: CharacterModel | null = null;
  private gunnerT = 0;
  private runs = 0;
  private tmpM = new THREE.Matrix4();
  private tmpC = new THREE.Color();

  constructor(private game: Game) {
    (game as any).yachtChaseTakedown = this;
    this.group.name = 'yacht-chase-takedown';
    this.game.gfx.scene.add(this.group);
    this.course = BUOY_OFF.map(([dx, dz]) => this.waterNear(CX + dx, CZ + dz));
    this.buoys = inst.batch('ring', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(7, 7, 7), color: 0xff5533 });
    this.buoys.visible = false; // run only: the 7 m rings float only while a chase is on
    for (const p of this.course) this.cones.push(inst.add('cone', { x: p.x, y: 0, z: p.y, sx: 1.4, sy: 3, sz: 1.4, color: 0xff5533, owner: this.group, visible: false }));
    this.startRing = inst.add('ring', { x: CX, y: 0.1, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down in the chase'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'yacht', name: 'YACHT', glyph: 'Y', bg: '#7a1f1f',
        rows: () => [
          { t: 'Yacht Chase Takedown', s: this.active ? `Bags ${this.bags}/3 - ${Math.ceil(Math.max(0, this.timeLeft))}s left` : '19:00-24:00 - chase the rival yacht off Sunset Shore', c: '#ff9a8a' },
          { t: 'Start chase', s: `3 bags x ${PAY.petty} dollars, takedown pays ${PAY.score} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private inHours() { return this.game.gfx.timeOfDay >= 19; }

  /** Nearest open-water point to x,z (depth >= 2.5 m); falls back to the raw point. */
  private waterNear(x: number, z: number): THREE.Vector2 {
    try {
      const city = this.game.city as any;
      if (typeof city?.isWater === 'function' && typeof city?.heightAt === 'function') {
        if (city.isWater(x, z) && SEA_Y - city.heightAt(x, z) >= 2.5) return new THREE.Vector2(x, z);
        for (let r = 8; r <= 64; r += 8) for (let a = 0; a < Math.PI * 2; a += Math.PI / 6) {
          const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
          if (city.isWater(px, pz) && SEA_Y - city.heightAt(px, pz) >= 2.5) return new THREE.Vector2(px, pz);
        }
      }
    } catch { /* fall back */ }
    return new THREE.Vector2(x, z);
  }

  private boatsApi(): any | undefined { return this.game.feature('Boats') as any; }

  private start() {
    if (this.disposed || this.active || this.game.dead || !this.inHours()) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 40 && !this.boatsApi()?.active) {
      this.game.hud.toast('YACHT CHASE', 'Go to the Sunset Shore ring first'); return;
    }
    const boats = this.boatsApi();
    if (!boats || !Array.isArray(boats.boats)) { this.game.hud.toast('YACHT CHASE', 'No boats system on this tier'); return; }
    const def = (id: string) => BOAT_DEFS.find((d) => d.id === id) ?? BOAT_DEFS[0];
    try {
      const rp = this.course[0];
      this.rival = new Boat(this.game, def('yacht'), new THREE.Vector3(rp.x, SEA_Y, rp.y), Math.atan2(this.course[1].x - rp.x, this.course[1].y - rp.y));
      boats.boats.push(this.rival);
      this.rival.driver = 'ai'; this.rival.moored = false;
      this.savedAi = { pts: this.course, i: 1 };
      this.rival.ai = this.savedAi;
      const mp = this.waterNear(CX - 30, CZ - 55);
      if (boats.active) {
        this.mine = null;
      } else {
        this.mine = new Boat(this.game, def('speed-h'), new THREE.Vector3(mp.x, SEA_Y, mp.y), Math.atan2(rp.x - mp.x, rp.y - mp.y));
        boats.boats.push(this.mine);
      }
      this.spawnGunner();
    } catch (e) {
      console.warn('yacht chase spawn failed', e);
      this.clearBoats();
      return;
    }
    this.active = true; this.syncRunMarks(); this.bags = 0; this.timeLeft = DURATION;
    this.slowedUntil = -1; this.ramCd = 0; this.boardCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'yacht-chase-takedown', text: 'Chase the rival yacht through the 3 buoys, board it 3 times' });
    try { this.game.wanted.addHeat(40); } catch { /* wanted optional */ }
    this.game.hud.toast('YACHT CHASE!', this.mine ? 'Board your runabout (F) and ram the yacht to slow it' : 'Chase the yacht - ram it to slow it, then hold alongside to board');
    this.playSnd('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.45);
  }

  private spawnGunner() {
    if (!this.rival || this.gunner || this.disposed) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('gang', false, () => 0.41));
      m.object.position.set(1.2, 1.05, 0.5);
      m.whenReady.then(() => { if (!this.disposed && this.gunner === m) m.play('idle', 0); }).catch(() => {});
      this.rival.vis.add(m.object);
      this.gunner = m;
    } catch { this.gunner = null; }
  }

  private removeGunner() {
    if (!this.gunner) return;
    this.gunner.object.removeFromParent();
    this.gunner = null;
  }

  private playerBoat(): Boat | null {
    const a = this.boatsApi()?.active as Boat | undefined;
    if (a && !a.wreck) return a;
    return this.mine && !this.mine.wreck && this.mine.driver === 'player' ? this.mine : null;
  }

  private slowRival(why: string) {
    if (!this.rival || this.rival.wreck || this.game.time < this.slowedUntil) return;
    this.savedAi = this.rival.ai ?? this.savedAi;
    this.rival.ai = null;
    this.slowedUntil = this.game.time + SLOW_TIME;
    this.rival.damage(14);
    this.game.hud.toast('YACHT SLOWED!', `${why} - hold alongside to board`);
    try { (this.game as any).fx?.emit?.('sparks', this.rival.position, { count: 8 }); } catch { /* fx optional */ }
    this.playSnd('/assets/audio/kenney-impact-sounds/thud_001.ogg', 0.5);
  }

  private boardBag() {
    if (!this.active || !this.rival || this.boardCd > 0) return;
    this.boardCd = 3;
    this.bags++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: `yacht bag ${this.bags}/3` });
    try { this.game.wanted.addHeat(20); } catch { /* wanted optional */ }
    this.game.hud.toast(`BAG BOARDED ${this.bags}/3`, `+${PAY.petty} dollars - the gunner shoves you off!`);
    this.playSnd('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.5);
    this.shoveOff();
    if (this.bags >= 3) this.finishTakedown();
  }

  private shoveOff() {
    const pb = this.playerBoat();
    if (pb && this.rival) {
      const dx = pb.position.x - this.rival.position.x, dz = pb.position.z - this.rival.position.z;
      const d = Math.max(1, Math.hypot(dx, dz));
      try { pb.body.applyImpulse({ x: (dx / d) * pb.def.mass * 5, y: 0, z: (dz / d) * pb.def.mass * 5 }, true); } catch { /* physics optional */ }
      this.game.shake = Math.max(this.game.shake, 0.12);
    }
    if (this.gunner) { try { this.gunner.play('punch', 0.05, true); } catch { /* not ready */ } this.gunnerT = 0.6; }
  }

  private finishTakedown() {
    if (!this.active || !this.rival) return;
    this.active = false; this.syncRunMarks();
    this.game.bus.emit('cash', { amount: PAY.score, reason: 'yacht takedown score' });
    try { this.game.wanted.addHeat(100); } catch { /* wanted optional */ }
    this.game.bus.emit('mission', { kind: 'pass', id: 'yacht-chase-takedown', text: `Yacht taken down - +${PAY.score} dollars` });
    this.game.hud.toast('YACHT BURNING!', `Takedown complete - +${PAY.score} dollars`);
    this.playSnd('/assets/audio/kenney-interface-sounds/success_002.ogg', 0.55);
    try {
      const dmg = (this.game as any).damage;
      if (dmg?.explode) dmg.explode(this.rival.position.clone(), 8, 1);
      else this.game.bus.emit('explosion', { position: this.rival.position.clone(), radius: 8 });
      this.rival.health = 0; // Boats turns it into a wreck: fire, smoke, then it sinks/resets
    } catch { /* damage optional */ }
    this.runs++;
    this.rival.ai = null; this.savedAi = null;
    this.removeGunner();
    this.setHud('');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.syncRunMarks();
    if (!ok) this.game.bus.emit('mission', { kind: 'fail', id: 'yacht-chase-takedown', text: why });
    this.game.hud.toast(ok ? 'CHASE OVER' : 'CHASE LOST', why);
    this.playSnd('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.45);
    if (this.rival) { this.rival.ai = null; this.rival.driver = null; this.rival.input.throttle = 0; if (!this.rival.wreck) try { this.rival.reset(); } catch { /* already gone */ } }
    this.removeGunner();
    this.setHud('');
    // Leave the yacht drifting where it is; only my spawned runabout is removed.
    this.clearMineOnly();
  }

  private clearMineOnly() {
    if (this.mine) {
      const boats = this.boatsApi();
      if (boats && Array.isArray(boats.boats)) { const i = boats.boats.indexOf(this.mine); if (i >= 0) boats.boats.splice(i, 1); }
      try { this.mine.dispose(); } catch { /* already gone */ }
      this.mine = null;
    }
  }

  private clearBoats() {
    const boats = this.boatsApi();
    for (const b of [this.rival, this.mine]) {
      if (!b) continue;
      if (boats && Array.isArray(boats.boats)) { const i = boats.boats.indexOf(b); if (i >= 0) boats.boats.splice(i, 1); }
      try { b.dispose(); } catch { /* already gone */ }
    }
    this.rival = null; this.mine = null; this.savedAi = null;
  }

  private playSnd(path: string, vol = 0.55) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* optional */ }
  }

  private syncRunMarks() {
    this.buoys.visible = this.active;
    for (const c of this.cones) c.setVisible(this.active);
  }

  private refreshBuoys() {
    this.syncRunMarks();
    for (let i = 0; i < 3; i++) {
      const p = this.course[i];
      this.tmpM.makeTranslation(p.x, 0.15, p.y);
      this.buoys.setMatrixAt(i, this.tmpM);
      this.buoys.setColorAt(i, this.tmpC.setHex(this.active ? 0xff5533 : 0x9a917f));
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > FAR && !this.active) { this.group.visible = false; return; }
    this.group.visible = true;
    this.refreshBuoys();
    const night = this.inHours();
    this.startRing.setVisible(!this.active && night);
    if (!this.active) {
      if (!night) { this.setHud('YACHT CHASE TAKEDOWN - runs 19:00-24:00 off Sunset Shore'); return; }
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ff5533'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.dead && Math.hypot(p.x - CX, p.z - CZ) < 30) {
        (this.game as any).interact?.offer({
          id: 'yacht-chase-start', x: CX, y: 1, z: CZ, r: 28, priority: 5, vehicleOk: true,
          label: `Start yacht chase - 3 bags x ${PAY.petty} dollars, takedown pays ${PAY.score} dollars`,
          act: () => this.start(),
        });
        this.setHud(`YACHT CHASE - 19:00-24:00 - chase, ram, board 3 times, bank ${PAY.score} dollars`);
      } else this.setHud('YACHT CHASE - 19:00-24:00 - meet at the Sunset Shore ring');
      return;
    }
    this.timeLeft -= dt;
    this.ramCd = Math.max(0, this.ramCd - dt);
    this.boardCd = Math.max(0, this.boardCd - dt);
    if (this.timeLeft <= 0) { this.end(false, `Out of time - ${this.bags} of 3 bags boarded`); return; }
    if (!this.rival || this.rival.wreck) { this.end(false, 'The rival yacht broke up'); return; }
    // slowed yacht coasts; bring its course back when the slow wears off
    if (this.slowedUntil > 0 && this.game.time >= this.slowedUntil && !this.rival.ai && this.savedAi && !this.rival.wreck) {
      this.rival.ai = this.savedAi; this.savedAi = null; this.slowedUntil = -1;
      this.game.hud.toast('YACHT UNDERWAY', 'Ram it again to slow it');
    }
    const slowed = this.game.time < this.slowedUntil;
    const pb = this.playerBoat();
    let dist = 999, pSpeed = 0;
    if (pb) { dist = Math.hypot(pb.position.x - this.rival.position.x, pb.position.z - this.rival.position.z); pSpeed = Math.abs(pb.speed); }
    // ram / wake-match: close and fast, or close and moving with it
    if (pb && !slowed && this.ramCd <= 0 && dist < 12.5 && pSpeed > 5) {
      this.ramCd = 4;
      this.slowRival(dist < 9.5 ? 'You rammed the yacht' : 'You matched its wake');
    }
    this.blip.x = this.rival.position.x; this.blip.z = this.rival.position.z; this.blip.color = slowed ? '#3cdc5a' : '#ff5533'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    if (this.gunner) {
      try {
        if (Math.hypot(cam.x - this.rival.position.x, cam.z - this.rival.position.z) < 140) {
          if (this.gunnerT > 0) { this.gunnerT -= dt; if (this.gunnerT <= 0) this.gunner.play('idle', 0.15); }
          this.gunner.update(dt);
          if (pb && dist < 16) { this.gunner.object.rotation.y = Math.atan2(pb.position.x - this.rival.position.x, pb.position.z - this.rival.position.z) + Math.PI; }
        }
      } catch { /* model not ready */ }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    const state = !pb ? 'BOARD YOUR BOAT (F) - then chase' : slowed ? `SLOWED - HOLD alongside to board bag ${Math.min(this.bags + 1, 3)}` : `CHASE - get within 12 m fast to slow it - ${Math.round(dist)}m`;
    this.setHud(`YACHT CHASE - BAGS ${this.bags}/3 - ${mins}:${String(secs).padStart(2, '0')} - ${state}`);
    if (pb && (slowed || dist < 10) && this.boardCd <= 0) {
      (this.game as any).interact?.offer({
        id: 'yacht-board-bag', x: this.rival.position.x, y: 1.5, z: this.rival.position.z, r: 13, priority: 9, hold: BOARD_HOLD, vehicleOk: true,
        label: `Hold to board - bag ${Math.min(this.bags + 1, 3)}/3 - +${PAY.petty} dollars`,
        act: () => this.boardBag(),
      });
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, bags: this.bags, timeLeft: Math.max(0, Math.round(this.timeLeft)),
      rival: !!this.rival, rivalSpeed: this.rival ? Math.round(this.rival.speed * 10) / 10 : 0,
      slowed: this.game.time < this.slowedUntil, gunner: !!this.gunner, night: this.inHours(), runs: this.runs,
      boats: !!this.game.feature('Boats'), x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeGunner();
    this.clearBoats();
    try { this.buoys.dispose(); this.cones.forEach((c) => c.remove()); this.startRing.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).yachtChaseTakedown;
  }
}
