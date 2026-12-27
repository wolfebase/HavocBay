/**
 * S1470 - Graffiti Tag Wars: spray it, they erase it.
 * Hours 18:00-24:00, on foot, on the west pavement of x = 246 at (234, 246). A home offer starts a
 * 4-minute war over 6 blipped walls. Spraying a wall pays PAY.petty and a wall that
 * stands 20 s pays PAY.job; spraying a fresh wall distracts the rival crew for 8 s,
 * otherwise they walk to your oldest tag and erase it. More walls than the rival at
 * the end pays PAY.gig. A rival catching you within 3 m costs 10 s and 25 heat.
 * City pedestrians are probed with `?.`; the 3 rival taggers are local CharacterModels,
 * so the war never depends on them. One wall batch, one blip, 1 Hz erase check.
 * Second mode (folded in from GraffitiCrewTurf, S2678): Crew Turf, from the ring at
 * (234, 258), any hour. Hold-to-paint all 6 walls, then hold them 10 s against rivals
 * that re-tag your walls; a clean hold (no re-tags) pays double and claims the block.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const CX = 234, CZ = 246;
const HOME_X = 234, HOME_Z = 235;
const CREW_X = 234, CREW_Z = 258;
const NEAR = 300;
const WAR = 240;
const CREW_S = 240;
const HOLD_SECS = 10;
const STAND_S = 20;
const DISTRACT_S = 8;
const OPEN_H = 18, CLOSE_H = 24;
const PLAYER_COL = 0x4f9a94;
const RIVAL_COL = 0xb06a7e;
const BLANK_COL = 0x70757c;
const WALL_Z = [-35, -21, -13, 13, 21, 35];

interface Wall { x: number; z: number; owner: 0 | 1 | 2; taggedAt: number; standingPaid: boolean; eraseProg: number; tagProg: number; ring: InstHandle; tag: THREE.Mesh; mat: THREE.MeshBasicMaterial; }
interface Rival { m: CharacterModel; x: number; z: number; target: number; fleeT: number; lastCatch: number; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  return tint(g.toNonIndexed().translate(x, y, z), hex);
}

export class GraffitiTagWars implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runWalls = new THREE.Group();
  private walls: Wall[] = [];
  private rivals: Rival[] = [];
  private homeRing!: InstHandle;
  private mode: '' | 'war' | 'crew' = '';
  private crewRetagged = 0;
  private crewHoldT = 0;
  private crewWins = 0;
  private crewClean = 0;
  private blip: Blip = { x: HOME_X, z: HOME_Z, color: '#4f9a94', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private left = 0;
  private distractT = 0;
  private wins = 0;
  private cityPeds = 0;
  private hzAcc = 0;

  constructor(private game: Game) {
    (game as any).graffitiTagWars = this;
    this.group.name = 'graffiti-tag-wars';
    this.group.userData.noBatch = true;
    this.runWalls.name = 'graffiti-run-walls';
    this.runWalls.visible = false;
    this.group.add(this.runWalls);
    this.game.gfx.scene.add(this.group);
    try { const s = JSON.parse(localStorage.getItem('havocbay-tag-wars') ?? '{}'); this.wins = Number(s.wins) || 0; this.crewWins = Number(s.crewWins) || 0; this.crewClean = Number(s.crewClean) || 0; } catch { /* first run */ }
    this.buildWalls();
    for (let i = 0; i < 3; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('gang', i % 2 === 1, () => 0.53 + i * 0.19));
      m.object.visible = false;
      this.group.add(m.object);
      this.rivals.push({ m, x: HOME_X, z: HOME_Z + i * 3 - 3, target: -1, fleeT: 0, lastCatch: -99 });
    }
    // At rest: only the TAG sign and its 2.5 m ring. All six walls appear only while a run is live.
    props.add(this.group, 'sign', { x: HOME_X, z: HOME_Z - 4.5, text: 'TAG', color: 0x4f9a94 });
    this.homeRing = inst.add('ring', { x: HOME_X, y: 0.06, z: HOME_Z, scale: 2.5, color: PLAYER_COL, owner: this.group });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'graffiti-tag-wars', name: 'GRAFFITI', glyph: 'G', bg: '#123a4a', rows: () => [
          { t: 'Tag Wars', s: this.mode === 'war' ? `Live - ${this.left}s left` : `6 walls, ${WAR}s, 18:00-24:00`, c: '#4f9a94' },
          { t: 'Crew Turf', s: this.mode === 'crew' ? `Live - hold all 6 walls` : `Hold all 6 walls, clean sweep pays double`, c: '#b06a7e', act: () => this.startCrew() },
        ]});
      } catch { /* phone not ready */ }
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9ef2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endWar(false, 'You went down'); });
  }

  private buildWalls() {
    // All six walls are run-only: their geometry and tags live in runWalls,
    // hidden when idle, so at rest only the TAG sign and ring show.
    const runParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < WALL_Z.length; i++) {
      const z = CZ + WALL_Z[i]!;
      runParts.push(part(new THREE.BoxGeometry(0.35, 2.6, 6.4), CX, 1.3, z, 0x6b5a4a));
      runParts.push(part(new THREE.BoxGeometry(0.5, 0.35, 6.8), CX, 2.75, z, 0xb8b0a0));
      runParts.push(part(new THREE.BoxGeometry(1.1, 0.18, 7.4), CX, 0.09, z, 0x4a4f55));
    }
    const geo = mergeGeometries(runParts, false);
    runParts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.runWalls.add(mesh);
    }
    for (let i = 0; i < WALL_Z.length; i++) {
      const z = CZ + WALL_Z[i];
      const mat = mats.uniqueBasic({ color: BLANK_COL, transparent: true });
      const tag = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 1.5), mat);
      tag.position.set(CX + 0.23, 1.35, z);
      tag.rotation.y = Math.PI / 2;
      tag.castShadow = false;
      this.runWalls.add(tag);
      const ring = inst.add('ring', { x: CX + 1.4, y: 0.06, z, scale: 3.4, color: PLAYER_COL, owner: this.group, visible: false });
      this.walls.push({ x: CX, z, owner: 0, taggedAt: 0, standingPaid: false, eraseProg: 0, tagProg: 0, ring, tag, mat });
    }
    this.paintIdle();
  }

  private paintIdle() {
    // Walls are hidden with runWalls at rest; reset tags to blank for the next run.
    for (const w of this.walls) {
      w.owner = 0;
      w.mat.color.setHex(BLANK_COL);
      w.mat.opacity = 1;
    }
  }

  private resetWalls() {
    for (const w of this.walls) {
      w.owner = 0; w.taggedAt = 0; w.standingPaid = false; w.eraseProg = 0; w.tagProg = 0;
      w.mat.color.setHex(BLANK_COL); w.mat.opacity = 1;
      w.ring.setColor(PLAYER_COL); w.ring.setVisible(true);
    }
  }

  private spawnRivals() {
    for (let i = 0; i < this.rivals.length; i++) {
      const r = this.rivals[i];
      r.x = HOME_X + 2; r.z = HOME_Z + i * 4 - 4; r.target = -1; r.fleeT = 0; r.lastCatch = -99;
      r.m.object.position.set(r.x, 0, r.z);
      r.m.object.visible = true;
      r.m.whenReady.then(() => r.m.play('idle', 0)).catch(() => {});
    }
  }

  private startWar() {
    if (this.live || this.game.dead || this.game.player.vehicle) return;
    const h = this.game.gfx.timeOfDay;
    if (h < OPEN_H || h >= CLOSE_H) return;
    this.mode = 'war'; this.live = true; this.left = WAR; this.distractT = 0;
    this.runWalls.visible = true;
    this.resetWalls(); this.spawnRivals();
    this.game.bus.emit('mission', { kind: 'start', id: 'graffiti-tag-wars', text: 'Tag Wars: spray 6 walls, keep them standing, beat the rival crew' });
    this.game.hud.toast('TAG WARS', 'Spray a wall, keep it standing 20 s. Spraying fresh walls distracts the rival crew.');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: new THREE.Vector3(HOME_X, 1, HOME_Z) });
  }

  private startCrew() {
    if (this.live || this.game.dead || this.game.player.vehicle) return;
    this.mode = 'crew'; this.live = true; this.left = CREW_S; this.distractT = 0;
    this.runWalls.visible = true;
    this.crewRetagged = 0; this.crewHoldT = 0;
    this.resetWalls(); this.spawnRivals();
    this.game.bus.emit('mission', { kind: 'start', id: 'graffiti-tag-wars-crew', text: 'Crew Turf: paint all 6 walls and hold them 10 s' });
    this.game.hud.toast('CREW TURF', `Hold to paint all 6 walls, then hold them ${HOLD_SECS} s. No re-tags pays double.`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: new THREE.Vector3(CREW_X, 1, CREW_Z) });
  }

  private spray(i: number) {
    if (!this.live || this.game.dead || this.game.player.vehicle) return;
    const w = this.walls[i];
    if (!w) return;
    const wasPlayer = w.owner === 1;
    w.owner = 1; w.taggedAt = this.game.time; w.standingPaid = false; w.eraseProg = 0; w.tagProg = 0;
    w.mat.color.setHex(PLAYER_COL);
    w.ring.setColor(0x3cdc5a);
    const id = this.mode === 'crew' ? 'graffiti-tag-wars-crew' : 'graffiti-tag-wars';
    if (this.mode === 'crew') {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'graffiti tag' });
      this.game.bus.emit('mission', { kind: 'checkpoint', id, text: `Wall ${i + 1} painted - hold all 6 for ${HOLD_SECS} s` });
      this.game.hud.toast(wasPlayer ? 'RE-PAINTED' : 'PAINTED', `Wall ${i + 1} - +${PAY.petty} dollars - hold all 6 for ${HOLD_SECS} s`);
    } else {
      this.distractT = DISTRACT_S;
      for (const r of this.rivals) { r.fleeT = 0; }
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'graffiti tag' });
      this.game.bus.emit('mission', { kind: 'checkpoint', id, text: `Wall ${i + 1} ${wasPlayer ? 're-sprayed' : 'tagged'} - rival crew distracted` });
      this.game.hud.toast(wasPlayer ? 'RE-SPRAYED' : 'TAGGED', `Wall ${i + 1} - +${PAY.petty} dollars, crew distracted for ${DISTRACT_S} s`);
      if (this.walls.every((x) => x.owner === 1)) this.endWar(true, 'All 6 walls yours');
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(w.x + 1.4, 1, w.z) });
  }

  private counts(): [number, number] {
    let p = 0, r = 0;
    for (const w of this.walls) { if (w.owner === 1) p++; else if (w.owner === 2) r++; }
    return [p, r];
  }

  private save() {
    try { localStorage.setItem('havocbay-tag-wars', JSON.stringify({ wins: this.wins, crewWins: this.crewWins, crewClean: this.crewClean })); } catch { /* private mode */ }
  }

  private claimBlock() {
    try {
      const gt: any = this.game.feature('GangTerritories');
      if (!gt) return;
      const terrs: Array<{ key: string; x: number; z: number }> = gt.territories ?? [];
      let best: { key: string; x: number; z: number } | null = null;
      for (const t of terrs) if (!best || Math.hypot(t.x - CX, t.z - CZ) < Math.hypot(best.x - CX, best.z - CZ)) best = t;
      if (!best) return;
      if (typeof gt.claimTerritory === 'function') gt.claimTerritory(best.key);
      else if (typeof gt.claim === 'function') gt.claim(best.key);
      else if (typeof gt.flip === 'function') { try { gt.flip({ key: best.key, x: best.x, z: best.z }); } catch { gt.owners?.set?.(best.key, 'player'); } }
      else gt.owners?.set?.(best.key, 'player');
      if (typeof gt.persist === 'function') { try { gt.persist(); } catch { /* keep playing */ } }
    } catch { /* GangTerritories absent / streamed out: the pay still landed */ }
  }

  private endWar(won: boolean, why: string) {
    if (!this.live) return;
    const isCrew = this.mode === 'crew';
    this.live = false; this.mode = ''; this.distractT = 0; this.crewHoldT = 0;
    this.runWalls.visible = false;
    const [p, r] = this.counts();
    for (const w of this.walls) w.ring.setVisible(false);
    for (const rv of this.rivals) { rv.target = -1; rv.m.object.visible = false; }
    if (isCrew) {
      if (won) {
        const clean = this.crewRetagged === 0;
        const pay = clean ? PAY.job * 2 : PAY.job;
        this.crewWins++; if (clean) this.crewClean++; this.save();
        this.game.bus.emit('cash', { amount: pay, reason: clean ? 'clean crew sweep' : 'crew turf held' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'graffiti-tag-wars-crew' });
        this.game.hud.toast(clean ? 'CLEAN SWEEP - BLOCK YOURS' : 'CREW TURF HELD', `${why} - +${pay} dollars${clean ? ' (double - no re-tags)' : ''}`);
        this.claimBlock();
      } else {
        this.game.bus.emit('mission', { kind: 'fail', id: 'graffiti-tag-wars-crew' });
        this.game.hud.toast('CREW TURF LOST', `${why} - ${p}/6 walls held`);
      }
    } else if (won && p > r) {
      this.wins++; this.save();
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'tag wars: corner won' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'graffiti-tag-wars' });
      this.game.hud.toast('CORNER WON', `${why} - ${p} walls vs ${r} - +${PAY.gig} dollars gig bonus`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'graffiti-tag-wars' });
      this.game.hud.toast('TAG WARS LOST', `${why} - ${p} walls vs ${r} rival walls`);
    }
    this.setHud('');
    this.paintIdle();
  }

  private hzTick() {
    const peds = (this.game as any).pedestrians?.peds;
    this.cityPeds = Array.isArray(peds) ? peds.length : 0;
    if (!this.live) return;
    const p = this.game.player.position;
    this.left -= 1;
    if (this.distractT > 0) this.distractT -= 1;
    if (this.mode === 'crew') {
      this.crewHoldT = this.walls.every((w) => w.owner === 1) ? this.crewHoldT + 1 : 0;
      if (this.crewHoldT >= HOLD_SECS) { this.endWar(true, 'All 6 walls held'); return; }
    } else {
      for (let i = 0; i < this.walls.length; i++) {
        const w = this.walls[i];
        if (w.owner === 1 && !w.standingPaid && this.game.time - w.taggedAt >= STAND_S) {
          w.standingPaid = true;
          this.game.bus.emit('cash', { amount: PAY.job, reason: 'tag stood 20 s' });
          this.game.hud.toast('STOOD 20 S', `Wall ${i + 1} held - +${PAY.job} dollars`);
        }
      }
    }
    this.assignTargets();
    for (const rv of this.rivals) {
      const dx = rv.x - p.x, dz = rv.z - p.z;
      if (dx * dx + dz * dz < 9 && rv.fleeT <= 0 && this.game.time - rv.lastCatch > 6) {
        rv.lastCatch = this.game.time; rv.fleeT = 5;
        this.left = Math.max(0, this.left - 10);
        try { (this.game as any).wanted?.addHeat?.(25); } catch { /* wanted optional */ }
        this.game.hud.toast('CAUGHT BY A RIVAL', 'Spotted - -10 s and +25 heat');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/cancel_001.ogg', { volume: 0.5, position: new THREE.Vector3(rv.x, 1, rv.z) });
      }
    }
    if (this.left <= 0) this.endWar(false, 'Time up');
  }

  private assignTargets() {
    if (this.mode === 'crew') {
      const taken = new Set<number>();
      for (const r of this.rivals) if (r.target >= 0 && this.walls[r.target]?.owner === 1) taken.add(r.target);
      for (const r of this.rivals) {
        if (r.fleeT > 0) { r.target = -1; continue; }
        if (r.target >= 0 && this.walls[r.target]?.owner === 1) continue;
        let best = -1, bestAge = Infinity;
        for (let i = 0; i < this.walls.length; i++) {
          if (taken.has(i) || this.walls[i].owner !== 1) continue;
          if (this.walls[i].taggedAt < bestAge) { best = i; bestAge = this.walls[i].taggedAt; }
        }
        r.target = best;
        if (best >= 0) taken.add(best);
      }
      return;
    }
    const taken = new Set<number>();
    for (const r of this.rivals) if (r.target >= 0) taken.add(r.target);
    for (const r of this.rivals) {
      if (this.distractT > 0 || r.fleeT > 0) { r.target = -1; continue; }
      const cur = this.walls[r.target];
      if (cur && (cur.owner === 1 || cur.owner === 0)) continue;
      let best = -1, bestAge = Infinity;
      for (let i = 0; i < this.walls.length; i++) {
        const w = this.walls[i];
        if (taken.has(i)) continue;
        if (w.owner === 1 && w.taggedAt < bestAge) { best = i; bestAge = w.taggedAt; }
      }
      if (best < 0) {
        let bd = Infinity;
        for (let i = 0; i < this.walls.length; i++) {
          if (taken.has(i) || this.walls[i].owner !== 0) continue;
          const d = (this.walls[i].z - r.z) ** 2;
          if (d < bd) { bd = d; best = i; }
        }
      }
      r.target = best;
      if (best >= 0) taken.add(best);
    }
  }

  private stepRival(r: Rival, dt: number) {
    const p = this.game.player.position;
    let tx = r.x, tz = r.z, speed = 0;
    if (r.fleeT > 0) {
      r.fleeT -= dt;
      const dx = r.x - p.x, dz = r.z - p.z, len = Math.hypot(dx, dz) || 1;
      tx = r.x + (dx / len) * 6; tz = r.z + (dz / len) * 6; speed = 3.6;
    } else if (this.distractT > 0) {
      tx = p.x; tz = p.z; speed = 3.4;
    } else if (r.target >= 0) {
      const w = this.walls[r.target];
      tx = w.x + 1.4; tz = w.z; speed = 3.2;
    }
    const dx = tx - r.x, dz = tz - r.z, dist = Math.hypot(dx, dz);
    if (dist > 0.15) {
      const step = Math.min(dist, speed * dt);
      r.x += (dx / dist) * step; r.z += (dz / dist) * step;
      r.m.object.rotation.y = Math.atan2(dx, dz);
    }
    r.m.object.position.set(r.x, 0, r.z);
    r.m.locomote(speed);
    r.m.update(dt);
    if (r.target >= 0 && dist < 2.2) {
      const w = this.walls[r.target];
      if (w.owner === 1) {
        w.eraseProg += dt;
        if (w.eraseProg >= 3) {
          w.owner = 0; w.eraseProg = 0; w.taggedAt = 0;
          w.mat.color.setHex(BLANK_COL); w.ring.setColor(0xff4444);
          if (this.mode === 'crew') { this.crewRetagged++; this.game.hud.toast('RE-TAGGED', `Rival crew scrubbed wall ${r.target + 1} - paint it again`); }
          else this.game.hud.toast('ERASED', `Rival crew scrubbed wall ${r.target + 1}`);
          r.target = -1;
        }
      } else if (w.owner === 0) {
        w.tagProg += dt;
        if (w.tagProg >= 3) {
          w.owner = 2; w.taggedAt = this.game.time; w.tagProg = 0;
          w.mat.color.setHex(RIVAL_COL);
          r.target = -1;
        }
      }
    } else if (r.target >= 0) {
      const w = this.walls[r.target];
      if (dist >= 2.2) { w.eraseProg = Math.max(0, w.eraseProg - dt * 2); w.tagProg = Math.max(0, w.tagProg - dt * 2); }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const h = this.game.gfx.timeOfDay;
    const inHours = h >= OPEN_H && h < CLOSE_H;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (onFoot && inHours && (p.x - HOME_X) ** 2 + (p.z - HOME_Z) ** 2 < 16) {
      if (!this.live) (this.game as any).interact?.offer({
        id: 'graffiti-tag-wars-start', x: HOME_X, y: 1, z: HOME_Z, r: 4, priority: 3,
        label: `Start Tag Wars - 4 minutes, 6 walls`,
        act: () => this.startWar(),
      });
    }
    if (onFoot && (p.x - CREW_X) ** 2 + (p.z - CREW_Z) ** 2 < 16 && !this.live) {
      (this.game as any).interact?.offer({
        id: 'graffiti-tag-wars-crew-start', x: CREW_X, y: 1, z: CREW_Z, r: 4, priority: 3,
        label: `Crew Turf - hold all 6 walls ${HOLD_SECS} s${this.crewWins ? ` (won ${this.crewWins}x, ${this.crewClean} clean)` : ''}`,
        act: () => this.startCrew(),
      });
    }
    if (this.live) {
      for (let i = 0; i < this.walls.length; i++) {
        const w = this.walls[i];
        if (onFoot && (p.x - (w.x + 1.4)) ** 2 + (p.z - w.z) ** 2 < 12.25) {
          (this.game as any).interact?.offer({
            id: `graffiti-tag-wars-wall-${i}`, x: w.x + 1.4, y: 1.3, z: w.z, r: 3.5, priority: 3,
            ...(this.mode === 'crew' ? { hold: 1.5 } : {}),
            label: this.mode === 'crew'
              ? `Hold: paint wall ${i + 1} - +${PAY.petty} dollars`
              : w.owner === 1 ? `Re-spray wall ${i + 1} - distract crew` : w.owner === 2 ? `Spray over wall ${i + 1} - +${PAY.petty} dollars` : `Spray wall ${i + 1} - +${PAY.petty} dollars`,
            act: () => this.spray(i),
          });
        }
      }
      for (const r of this.rivals) if (r.m.object.visible) this.stepRival(r, d);
      let bi = -1, bd = Infinity;
      for (let i = 0; i < this.walls.length; i++) {
        if (this.walls[i].owner === 1) continue;
        const dd = (p.x - this.walls[i].x) ** 2 + (p.z - this.walls[i].z) ** 2;
        if (dd < bd) { bd = dd; bi = i; }
      }
      if (bi >= 0) { this.blip.x = this.walls[bi].x + 1.4; this.blip.z = this.walls[bi].z; }
      else { this.blip.x = HOME_X; this.blip.z = HOME_Z; }
      this.game.frameBlips.push(this.blip);
      const [pc, rc] = this.counts();
      this.setHud(this.mode === 'crew'
        ? `CREW TURF ${Math.max(0, Math.ceil(this.left))}s - You ${pc}/6 - hold all ${HOLD_SECS} s${this.crewHoldT ? ` (${this.crewHoldT}/${HOLD_SECS})` : ''}${this.crewRetagged ? ` - re-tagged ${this.crewRetagged}x` : ''}`
        : `TAG WARS ${Math.max(0, Math.ceil(this.left))}s - You ${pc} / Rival ${rc} - keep tags standing 20 s`);
    } else {
      if (inHours) { this.blip.x = HOME_X; this.blip.z = HOME_Z; } else { this.blip.x = CREW_X; this.blip.z = CREW_Z; }
      this.game.frameBlips.push(this.blip);
      if (onFoot && (p.x - CREW_X) ** 2 + (p.z - CREW_Z) ** 2 < 16) this.setHud('Crew Turf: paint all 6 walls, hold them against rivals');
      else if (onFoot && (p.x - HOME_X) ** 2 + (p.z - HOME_Z) ** 2 < 16) this.setHud(inHours ? 'Tag Wars: spray the 6 walls, keep them standing' : `Tag Wars opens ${OPEN_H}:00 - Crew Turf is open now`);
      else this.setHud('');
    }
    this.hzAcc += dt;
    if (this.hzAcc >= 1) { this.hzAcc = 0; this.hzTick(); }
  }

  busy(): boolean { return this.live; }

  debug() {
    const [p, r] = this.counts();
    return { active: this.live, visible: this.group.visible, mode: this.mode, playerWalls: p, rivalWalls: r, left: Math.max(0, Math.ceil(this.left)), crewHold: this.crewHoldT, crewRetagged: this.crewRetagged, wins: this.wins, crewWins: this.crewWins, cityPeds: this.cityPeds, rivals: this.rivals.length };
  }

  stop() { this.endWar(false, 'War called off'); }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry) m.geometry.dispose();
    });
    for (const w of this.walls) { w.ring.remove(); w.mat.dispose(); }
    this.walls.length = 0;
    this.homeRing?.remove();
    this.hud?.remove();
    delete (this.game as any).graffitiTagWars;
  }
}
