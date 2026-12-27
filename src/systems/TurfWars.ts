/**
 * S220 / S2857 — Turf wars. Three original crews (Neon Kings, Docks Iron, Shore
 * Sirens) contest 12 city blocks. 36 logical patrols walk the pavements (11 m
 * from a road centre) round their block; only the 8 nearest to the player get
 * a real CharacterModel (crew-coloured jacket + cap, normal height), the rest
 * stay logical positions. War routes follow the pavement grid (BFS over the
 * 11 m offset lines) so a crew crosses a street only at a crossing corner.
 * 6 real crew cars park by the safehouses, and one merged mesh carries the
 * three safehouse banners + 12 block flags. A 1 Hz director flips a block
 * when a rival patrol holds it for 120 s; wars flare every 20 real minutes
 * (first one 60 s in, so the stream sees it) for 5 minutes.
 * Player jobs: E at a safehouse takes a crate run (90 s, 80-200 dollars) or,
 * during a war, a defence (hold E 3 s at 4 checkpoints in order, 200-400).
 * Player claim: hold a contested block (offer, hold 1 s) and stay inside it -
 * the claim meter fills over CLAIM_SECS; a full meter flips the block to the
 * challenger crew and pays PAY.job. A rival (owner-crew) patrol close to the
 * player knocks 10 s off the meter. Leaving the block decays the meter.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook, type Look } from '../entities/CharacterModel';

interface Crew { id: string; name: string; color: number; css: string; home: [number, number]; park: [number, number, number]; }
const CREWS: Crew[] = [
  // home = banner pole at a pavement corner, 15.6 m from the crossing middle
  // (164,-82) / (-246,82) / (246,328); park = kerb bay on that pavement, dir = z step away from the road.
  { id: 'neon', name: 'Neon Kings', color: 0xff3df0, css: '#ff3df0', home: [153, -93], park: [153, -107, -1] },
  { id: 'docks', name: 'Docks Iron', color: 0xff8a3d, css: '#ff8a3d', home: [-257, 93], park: [-257, 107, 1] },
  { id: 'shore', name: 'Shore Sirens', color: 0x2ee6ff, css: '#2ee6ff', home: [257, 317], park: [257, 303, -1] },
];
const MAX_MODELS = 8; // CharacterModel instances alive at most
const MODEL_RANGE = 70; // only patrols this close to the player get a model
const PAVE = 30; // block-centre offset of the pavement perimeter (41 - 11 from a road centre)
const ROADS = [-369, -287, -205, -123, -41, 41, 123, 205, 287, 369];
const LINES: number[] = [];
for (const r of ROADS) { LINES.push(r - 11, r + 11); }
LINES.sort((a, b) => a - b);
const BLOCKS: Array<[number, number, number]> = [ // x, z, home crew
  [123, -41, 0], [123, 41, 0], [205, -41, 0], [205, 41, 0],
  [-369, -41, 1], [-369, 41, 1], [-287, -41, 1], [-287, 41, 1],
  [41, 287, 2], [123, 287, 2], [123, 369, 2], [205, 369, 2],
];
const PATROLS_PER_BLOCK = 3;
const HOLD_SECS = 120;
const WAR_SECS = 300;
const RUN_SECS = 90;
const COOLDOWN_SECS = 600;
const CLAIM_SECS = 20; // active hold time to flip a contested block
const CLAIM_DECAY = 2; // meter loss per second away from the block / in a vehicle
const RIVAL_HIT_SECS = 10; // meter loss when a rival patrol breaks the hold
const RIVAL_HIT_CD = 2.5; // seconds between rival hits
const CLAIM_COOLDOWN = 10;
const R = 34; // block hold radius
const tmpM = new THREE.Matrix4();
const tmpQ = new THREE.Quaternion();
const tmpV = new THREE.Vector3();
const tmpS = new THREE.Vector3(1, 1, 1);
const tmpC = new THREE.Color();
const UP = new THREE.Vector3(0, 1, 0);

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}
interface Patrol { block: number; crew: number; off: number; s: number; x: number; z: number; yaw: number; moving: boolean; curSpeed: number; wp: [number, number][] | null; wpi: number; orbitBlock: number; destOff: number; }
interface BlockState { owner: number; challenger: number; hold: number; holdT: number; }

function perimeterPoint(bx: number, bz: number, off: number): [number, number] {
  const per = PAVE * 4, d = ((off % 1) + 1) % 1 * per;
  if (d < PAVE) return [bx - PAVE + d, bz - PAVE];
  if (d < PAVE * 2) return [bx + PAVE, bz - PAVE + (d - PAVE)];
  if (d < PAVE * 3) return [bx + PAVE - (d - PAVE * 2), bz + PAVE];
  return [bx - PAVE, bz + PAVE - (d - PAVE * 3)];
}
function crewLook(crew: number, female: boolean, seed: number): Look {
  let state = (seed * 9301 + 49297) % 233280;
  const rng = () => { state = (state * 9301 + 49297) % 233280; return state / 233280; };
  const look = randomLook('gang', female, rng);
  look.jacket = CREWS[crew].color; look.sleeveColor = CREWS[crew].color; look.bandColor = CREWS[crew].color;
  look.hat = 'cap'; look.hatColor = CREWS[crew].color;
  return look;
}

export class TurfWars implements System {
  private group = new THREE.Group();
  private flagMesh!: THREE.InstancedMesh;
  private patrols: Patrol[] = [];
  private shown: { patrol: number; model: CharacterModel }[] = [];
  private modelT = 0;
  private blocks: BlockState[] = [];
  private cars: Vehicle[] = [];
  private tickT = 0;
  private war: { block: number; t: number } | null = null;
  private nextWar = 60;
  private job: { kind: 'run' | 'defence'; crew: number; block: number; t: number; step: number; hold: number; pay: number } | null = null;
  private cooldown = 0;
  private loiter: Map<number, number> = new Map();
  private loiterFired = new Set<number>();
  private claim: { block: number; crew: number; meter: number } | null = null;
  private claimCooldown = 0;
  private rivalHitCd = 0;
  private flips = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private claimRing!: InstHandle;
  private blipClaim: Blip = { x: 0, z: 0, color: '#ffffff', size: 16 };
  private disposed = false;
  private runs = 0;
  private defences = 0;

  constructor(private game: Game) {
    (game as any).turfWars = this;
    this.group.name = 'turf-wars';
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    for (const [x, z, home] of BLOCKS) this.blocks.push({ owner: home, challenger: (home + 1) % 3, hold: 0, holdT: 0 });
    for (let b = 0; b < BLOCKS.length; b++) for (let k = 0; k < PATROLS_PER_BLOCK; k++) {
      const off = k / PATROLS_PER_BLOCK;
      const [x, z] = perimeterPoint(BLOCKS[b][0], BLOCKS[b][1], off);
      this.patrols.push({ block: b, crew: BLOCKS[b][2], off, s: 1.3 + (k % 2) * 0.3, x, z, yaw: 0, moving: false, curSpeed: 0, wp: null, wpi: 0, orbitBlock: b, destOff: off });
    }

    // Safehouse kit: pole + banner + thin ground ring, merged, one draw.
    const parts: THREE.BufferGeometry[] = [];
    CREWS.forEach((c, ci) => {
      const [hx, hz] = c.home;
      const g = new THREE.BoxGeometry(0.18, 4.6, 0.18); parts.push(tint(g.translate(hx, 2.3, hz), 0x39404d));
      const banner = new THREE.BoxGeometry(3.4, 1.1, 0.12); banner.rotateY(ci * 1.1); parts.push(tint(banner, c.color));
      parts[parts.length - 1].translate(hx, 4.1, hz);
      const ring = new THREE.TorusGeometry(3, 0.09, 6, 24); ring.rotateX(Math.PI / 2); parts.push(tint(ring.translate(hx, 0.07, hz), c.color));
    });
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.2, emissive: 0xffffff, emissiveIntensity: 0.25 }));
    kit.name = 'turf-safehouses'; kit.frustumCulled = false;
    this.group.add(kit);

    // Block flags: poles in one InstancedMesh, flags in another (colour = owner).
    this.flagMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1.6, 0.9, 0.06), mats.std({ roughness: 0.6, side: THREE.DoubleSide, emissive: 0xffffff, emissiveIntensity: 0.35 }), BLOCKS.length);
    this.flagMesh.name = 'turf-flags'; this.flagMesh.frustumCulled = false;
    const poleGeo = new THREE.CylinderGeometry(0.07, 0.09, 3.4, 6);
    const poleMesh = new THREE.InstancedMesh(poleGeo, mats.std({ color: 0x9aa3ad, roughness: 0.5, metalness: 0.6 }), BLOCKS.length);
    poleMesh.name = 'turf-flagpoles'; poleMesh.frustumCulled = false;
    BLOCKS.forEach(([x, z], i) => {
      tmpM.compose(tmpV.set(x - 18, 1.7, z - 18), tmpQ.identity(), tmpS); poleMesh.setMatrixAt(i, tmpM);
      tmpM.compose(tmpV.set(x - 18, 3.3, z - 18), tmpQ.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -0.5), tmpS); this.flagMesh.setMatrixAt(i, tmpM);
      tmpC.setHex(CREWS[this.blocks[i].owner].color); this.flagMesh.setColorAt(i, tmpC);
    });
    this.group.add(poleMesh, this.flagMesh);
    this.game.gfx.scene.add(this.group);
    this.claimRing = inst.add('ring', { x: 0, y: 0.06, z: 0, scale: R, color: 0xffffff, owner: this.group, visible: false });

    // 6 real crew cars parked at the safehouses (physics props, driverless).
    const kinds = ['sedan', 'muscle', 'sedan', 'sports', 'sedan', 'muscle'];
    try {
      CREWS.forEach((c, ci) => {
        for (let k = 0; k < 2; k++) {
          const [px, pz, pd] = c.park;
          const v = this.game.spawnVehicle(kinds[ci * 2 + k], new THREE.Vector3(px, 0.9, pz + k * 7 * pd), 0, c.color);
          v.driver = null;
          this.cars.push(v);
        }
      });
    } catch { /* cars are dressing; the system runs without them */ }
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: !!this.war || !!this.job, visible: this.group.visible, blocks: BLOCKS.length,
      patrols: this.patrols.length, models: this.shown.length, maxModels: MAX_MODELS,
      homes: CREWS.map((c) => `${c.home[0]},${c.home[1]}`), cars: this.cars.length,
      war: this.war ? BLOCKS[this.war.block][0] + ',' + BLOCKS[this.war.block][1] : null,
      warLeft: this.war ? Math.ceil(this.war.t) : 0,
      job: this.job ? this.job.kind : null, jobLeft: this.job ? Math.ceil(this.job.t) : 0,
      cooldown: Math.ceil(this.cooldown), runs: this.runs, defences: this.defences, flips: this.flips,
      claim: this.claim ? { block: this.claim.block, crew: CREWS[this.claim.crew].id, meter: +this.claim.meter.toFixed(1) } : null,
      claimCooldown: Math.ceil(this.claimCooldown),
      contested: this.blocks.filter((_, i) => this.isContested(i, p)).length,
      owners: this.blocks.map((b) => CREWS[b.owner].id),
      playerDist: +Math.hypot(p.x, p.z).toFixed(1),
    };
  }

  busy() { return !!this.claim || !!this.job; }

  stop() {
    if (!this.war && !this.job && !this.claim) return;
    if (this.war) { this.game.bus.emit('mission', { kind: 'abandon', id: 'turfwar', text: 'War called off' }); this.war = null; this.nextWar = 1200; this.loiter.clear(); this.loiterFired.clear(); this.routeAllHome(); }
    if (this.job) { this.game.bus.emit('mission', { kind: 'abandon', id: this.job.kind === 'run' ? 'turf-run' : 'turf-defence', text: 'Called off' }); this.job = null; }
    if (this.claim) { this.game.bus.emit('mission', { kind: 'abandon', id: 'turf-claim', text: 'Claim called off' }); this.claim = null; this.setHud(''); }
  }

  dispose() {
    this.disposed = true;
    for (const s of this.shown) this.group.remove(s.model.object);
    this.shown.length = 0;
    this.stop();
    this.hud?.remove(); this.hud = null;
    this.claimRing?.remove();
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
    this.cars.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).turfWars;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  // Contested: war block, passive rival hold building, a rival patrol inside
  // the block, or an owner-crew patrol close enough to contest the player.
  private isContested(bi: number, p: { x: number; z: number }): boolean {
    const b = this.blocks[bi];
    if (this.war?.block === bi || b.holdT > 0) return true;
    const [x, z] = BLOCKS[bi];
    for (const q of this.patrols) {
      if (Math.hypot(q.x - x, q.z - z) >= R) continue;
      if (q.crew !== b.owner) return true;
      if (Math.hypot(q.x - p.x, q.z - p.z) < 12) return true;
    }
    return false;
  }

  private startClaim(block: number) {
    if (this.claim || this.job || this.claimCooldown > 0) return;
    const crew = this.blocks[block].challenger;
    this.claim = { block, crew, meter: 0 };
    this.rivalHitCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'turf-claim', text: `Hold ${CREWS[crew].name} block` });
    this.game.bus.emit('toast', { big: `HOLD FOR ${CREWS[crew].name.toUpperCase()}`, small: `Stay inside the ring ${CLAIM_SECS}s - full meter flips the block (+${PAY.job})` });
  }

  private cancelClaim(why: string) {
    if (!this.claim) return;
    this.claim = null; this.setHud('');
    this.game.bus.emit('toast', { big: 'HOLD LOST', small: why });
    this.game.bus.emit('mission', { kind: 'fail', id: 'turf-claim', text: 'Hold lost' });
  }

  private setFlag(i: number) {
    tmpC.setHex(CREWS[this.blocks[i].owner].color);
    this.flagMesh.setColorAt(i, tmpC);
    if (this.flagMesh.instanceColor) this.flagMesh.instanceColor.needsUpdate = true;
  }

  private flip(block: number, to: number, why: string) {
    const b = this.blocks[block];
    if (b.owner === to) return;
    b.owner = to; b.hold = 0; b.holdT = 0; b.challenger = (to + 1) % 3;
    this.setFlag(block);
    const [x, z] = BLOCKS[block];
    this.game.bus.emit('toast', { big: `${CREWS[to].name.toUpperCase()} TAKE A BLOCK`, small: `${why} · (${x}, ${z})` });
    this.game.frameBlips.push({ x, z, color: CREWS[to].css, size: 18 });
    this.game.shake = Math.max(this.game.shake, 0.03);
  }

  private startWar() {
    // War over the contested block with the longest rival hold, else a random one.
    let bi = 0, best = -1;
    this.blocks.forEach((b, i) => { if (b.hold > best) { best = b.hold; bi = i; } });
    this.war = { block: bi, t: WAR_SECS };
    this.loiter.clear(); this.loiterFired.clear();
    this.patrols.forEach((pat, i) => {
      if (pat.block === bi) { pat.orbitBlock = bi; pat.wp = null; return; }
      // Rival and owner crews alike converge on a pavement edge point of the war block.
      this.routeTo(pat, bi, ((i % 8) + 0.5) / 8);
    });
    this.game.bus.emit('toast', { big: 'TURF WAR!', small: `${CREWS[this.blocks[bi].owner].name} hold (${BLOCKS[bi][0]}, ${BLOCKS[bi][1]}) — rivals are converging` });
    this.game.bus.emit('mission', { kind: 'start', id: 'turfwar', text: 'Turf war' });
    this.game.frameBlips.push({ x: BLOCKS[bi][0], z: BLOCKS[bi][1], color: '#ff2222', size: 20 });
  }

  private stepToward(pat: Patrol, tx: number, tz: number, dt: number, speed: number): boolean {
    const dx = tx - pat.x, dz = tz - pat.z, dist = Math.hypot(dx, dz);
    if (dist < 0.25) { pat.moving = false; pat.curSpeed = 0; return true; }
    const step = Math.min(speed * dt, dist);
    pat.x += dx / dist * step; pat.z += dz / dist * step;
    pat.yaw = Math.atan2(dx, dz); pat.moving = true; pat.curSpeed = speed;
    return false;
  }

  // BFS over pavement-line nodes (LINES x LINES). Patrols only ever travel
  // along a line 11 m from a road centre, turning at a crossing corner.
  private routeTo(pat: Patrol, block: number, off: number) {
    pat.destOff = off; pat.orbitBlock = block;
    const [tx, tz] = perimeterPoint(BLOCKS[block][0], BLOCKS[block][1], off);
    let vi = -1, hi = -1;
    for (let i = 0; i < LINES.length; i++) if (Math.abs(pat.x - LINES[i]) < 2) { vi = i; break; }
    if (vi >= 0) { let bd = 1e9; for (let j = 0; j < LINES.length; j++) { const d = Math.abs(pat.z - LINES[j]); if (d < bd) { bd = d; hi = j; } } }
    else { let bd = 1e9; for (let j = 0; j < LINES.length; j++) if (Math.abs(pat.z - LINES[j]) < 2) { hi = j; break; }
      if (hi < 0) hi = 0; if (vi < 0) { bd = 1e9; for (let i = 0; i < LINES.length; i++) { const d = Math.abs(pat.x - LINES[i]); if (d < bd) { bd = d; vi = i; } } } }
    let gv = 0, gh = 0, bd = 1e9;
    for (let i = 0; i < LINES.length; i++) { const d = Math.abs(tx - LINES[i]); if (d < bd) { bd = d; gv = i; } }
    bd = 1e9; for (let j = 0; j < LINES.length; j++) { const d = Math.abs(tz - LINES[j]); if (d < bd) { bd = d; gh = j; } }
    const start = vi * 20 + hi, goal = gv * 20 + gh;
    const prev = new Int16Array(400).fill(-1), queue = new Int16Array(400);
    const visited = new Uint8Array(400); let qh = 0, qt = 0;
    queue[qt++] = start; visited[start] = 1;
    while (qh < qt) {
      const cur = queue[qh++]; if (cur === goal) break;
      const cv = (cur / 20) | 0, ch = cur % 20;
      const nb = [cv > 0 ? cur - 20 : -1, cv < 19 ? cur + 20 : -1, ch > 0 ? cur - 1 : -1, ch < 19 ? cur + 1 : -1];
      for (const n of nb) if (n >= 0 && !visited[n]) { visited[n] = 1; prev[n] = cur; queue[qt++] = n; }
    }
    if (!visited[goal]) { pat.wp = null; return; }
    const path: [number, number][] = [];
    for (let cur = goal; cur !== -1; cur = prev[cur]) path.push([LINES[(cur / 20) | 0], LINES[cur % 20]]);
    path.reverse();
    const wp: [number, number][] = [];
    for (const pt of path) if (!wp.length || wp[wp.length - 1][0] !== pt[0] || wp[wp.length - 1][1] !== pt[1]) wp.push(pt);
    if (!wp.length || wp[wp.length - 1][0] !== tx || wp[wp.length - 1][1] !== tz) wp.push([tx, tz]);
    pat.wp = wp; pat.wpi = 0;
  }

  private routeAllHome() {
    for (const pat of this.patrols) {
      if (pat.wp || pat.orbitBlock !== pat.block) this.routeTo(pat, pat.block, pat.off);
      else pat.orbitBlock = pat.block;
    }
  }

  private refreshModels(p: { x: number; z: number }) {
    const cand: { i: number; d: number }[] = [];
    for (let i = 0; i < this.patrols.length; i++) {
      const pat = this.patrols[i];
      const d = (pat.x - p.x) ** 2 + (pat.z - p.z) ** 2;
      if (d < MODEL_RANGE * MODEL_RANGE) cand.push({ i, d });
    }
    cand.sort((a, b) => a.d - b.d);
    const keep = new Set(cand.slice(0, MAX_MODELS).map((c) => c.i));
    for (let k = this.shown.length - 1; k >= 0; k--) if (!keep.has(this.shown[k].patrol)) { this.group.remove(this.shown[k].model.object); this.shown.splice(k, 1); }
    for (const c of cand.slice(0, MAX_MODELS)) {
      if (this.shown.some((s) => s.patrol === c.i)) continue;
      const pat = this.patrols[c.i];
      const model = new CharacterModel(MODELS[c.i % 2 ? 'woman' : 'man']);
      model.applyLook(crewLook(pat.crew, c.i % 2 === 1, c.i + 1));
      model.object.position.set(pat.x, 0, pat.z); model.object.rotation.y = pat.yaw;
      this.group.add(model.object);
      this.shown.push({ patrol: c.i, model });
    }
  }

  private nearSafehouse(): number { // crew index, or -1
    const p = this.game.player.position;
    let best = -1, bestD = 7;
    for (let i = 0; i < CREWS.length; i++) {
      const d = Math.hypot(p.x - CREWS[i].home[0], p.z - CREWS[i].home[1]);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }
  private blipRun: Blip = { x: 0, z: 0, color: '#ffffff', size: 14 };
  private blipDef: Blip = { x: 0, z: 0, color: '#ffd45a', size: 16 };
  private blipWar: Blip = { x: 0, z: 0, color: '#ff2222', size: 18 };

  private takeRun(crew: number) {
    const owned = this.blocks.map((b, i) => (b.owner === crew ? i : -1)).filter((i) => i >= 0);
    if (!owned.length) { this.game.bus.emit('toast', { big: 'NO FRIENDLY BLOCK', small: `${CREWS[crew].name} hold nothing right now` }); return; }
    const block = owned[(Math.random() * owned.length) | 0];
    this.job = { kind: 'run', crew, block, t: RUN_SECS, step: 0, hold: 0, pay: 80 + ((Math.random() * 121) | 0) };
    this.game.bus.emit('toast', { big: 'CRATE RUN', small: `Deliver to (${BLOCKS[block][0]}, ${BLOCKS[block][1]}) in ${RUN_SECS}s · $${this.job.pay}` });
    this.game.bus.emit('mission', { kind: 'start', id: 'turf-run', text: 'Crate run' });
  }

  private takeDefence(crew: number) {
    if (!this.war) return;
    this.job = { kind: 'defence', crew, block: this.war.block, t: 300, step: 0, hold: 0, pay: 200 + ((Math.random() * 201) | 0) };
    this.game.bus.emit('toast', { big: 'DEFEND THE BLOCK', small: `Hold E 3s at 4 checkpoints in order · $${this.job.pay}` });
    this.game.bus.emit('mission', { kind: 'start', id: 'turf-defence', text: 'Defend' });
  }

  private checkpointPos(step: number): [number, number] {
    const [x, z] = BLOCKS[this.job!.block];
    const a = step * Math.PI / 2 + Math.PI / 4;
    return [x + Math.cos(a) * 14, z + Math.sin(a) * 14];
  }

  private director() {
    // War clock.
    if (this.war) {
      this.war.t -= 1;
      if (this.war.t <= 0) {
        if (this.claim?.block === this.war.block) this.cancelClaim('The war ended first');
        if (this.job?.kind === 'defence') { this.game.bus.emit('toast', { big: 'DEFENCE FAILED', small: 'The war outlasted you — the block is lost' }); this.flip(this.war.block, this.blocks[this.war.block].challenger, 'War won by the rivals'); }
        this.war = null; this.nextWar = 1200;
        this.routeAllHome();
        this.game.bus.emit('mission', { kind: 'pass', id: 'turfwar', text: 'War ended' });
      }
    } else {
      this.nextWar -= 1;
      if (this.nextWar <= 0) this.startWar();
    }
    // Claim flipping: a rival patrol inside the block builds the hold.
    for (let bi = 0; bi < BLOCKS.length; bi++) {
      const b = this.blocks[bi];
      const [x, z] = BLOCKS[bi];
      let pressure = false;
      for (const p of this.patrols) {
        if (p.crew !== b.challenger) continue;
        if (Math.hypot(p.x - x, p.z - z) < R) { pressure = true; break; }
      }
      if (pressure) {
        b.holdT += 1;
        if (b.holdT >= HOLD_SECS) { if (this.claim?.block === bi) this.cancelClaim('The crew took it first'); this.flip(bi, b.challenger, `Held for ${HOLD_SECS}s`); continue; }
        b.hold = b.holdT;
      } else if (b.holdT > 0) { b.holdT = Math.max(0, b.holdT - 2); b.hold = b.holdT; }
      // Loitering in a rival block during a war raises wanted.
      if (this.war && bi === this.war.block && !this.loiterFired.has(bi) && this.busy()) { // only for somebody who took a side: not for a passer-by
        const p = this.game.player.position;
        if (Math.hypot(p.x - x, p.z - z) < 25) {
          const t = (this.loiter.get(bi) ?? 0) + 1; this.loiter.set(bi, t);
          if (t >= 5) { this.loiterFired.add(bi); this.game.bus.emit('crime', { kind: 'turfLoiter', heat: 100, position: p }); }
        } else this.loiter.set(bi, 0);
      }
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    if (this.cooldown > 0) this.cooldown -= dt;
    this.tickT -= dt;
    if (this.tickT <= 0) { this.tickT = 1; this.director(); }

    // Patrols: pavement-perimeter walk; during a war, follow a pavement-grid
    // route to the war block, then orbit its pavement perimeter.
    for (const pat of this.patrols) {
      if (pat.wp) {
        const wp = pat.wp[pat.wpi];
        if (this.stepToward(pat, wp[0], wp[1], dt, pat.s) && ++pat.wpi >= pat.wp.length) {
          if (this.war && pat.orbitBlock === this.war.block) pat.off = pat.destOff;
          else pat.off = pat.destOff;
          pat.wp = null;
        }
      } else {
        const block = this.war && pat.orbitBlock === this.war.block ? this.war.block : pat.block;
        pat.off = (pat.off + pat.s * dt / (PAVE * 4)) % 1;
        const [tx, tz] = perimeterPoint(BLOCKS[block][0], BLOCKS[block][1], pat.off);
        this.stepToward(pat, tx, tz, dt, pat.s);
      }
    }
    this.modelT -= dt;
    if (this.modelT <= 0) { this.modelT = 0.4; this.refreshModels(p); }
    for (const s of this.shown) {
      const pat = this.patrols[s.patrol];
      s.model.object.position.set(pat.x, 0, pat.z);
      s.model.object.rotation.y = pat.yaw;
      s.model.locomote(pat.moving ? pat.curSpeed : 0);
      s.model.update(dt);
    }

    if (this.claimCooldown > 0) this.claimCooldown -= dt;
    if (this.rivalHitCd > 0) this.rivalHitCd -= dt;
    // Safehouse jobs and block claims as offers (E on desktop, tap-hold on phones).
    if (!this.job && !this.claim && !this.disposed) {
      const near = this.nearSafehouse();
      if (near >= 0) {
        (this.game as any).interact?.offer({
          id: 'turf-safehouse', x: CREWS[near].home[0], y: 1, z: CREWS[near].home[1], r: 7, priority: 4, hold: 1,
          label: this.war ? `Defend ${CREWS[near].name}` : `Crate run - ${CREWS[near].name}`,
          act: () => {
            if (this.cooldown <= 0) { if (this.war) this.takeDefence(near); else this.takeRun(near); }
            else this.game.bus.emit('toast', { big: 'ON COOLDOWN', small: `${Math.ceil(this.cooldown)}s until the next run` });
          },
        });
      } else if (this.claimCooldown <= 0 && !g.player.vehicle && !g.dead) {
        for (let bi = 0; bi < BLOCKS.length; bi++) {
          const [x, z] = BLOCKS[bi];
          if (Math.hypot(p.x - x, p.z - z) < R && this.isContested(bi, p)) {
            (this.game as any).interact?.offer({
              id: `turf-claim-${bi}`, x, y: 1, z, r: R, priority: 5, hold: 1,
              label: `Hold block for ${CREWS[this.blocks[bi].challenger].name} - ${PAY.job} dollars`,
              act: () => this.startClaim(bi),
            });
            break;
          }
        }
      }
    }
    if (this.job) {
      const j = this.job;
      j.t -= dt;
      const [bx, bz] = BLOCKS[j.block];
      if (j.kind === 'run') {
        this.blipRun.x = bx; this.blipRun.z = bz; this.blipRun.color = CREWS[j.crew].css;
        this.game.frameBlips.push(this.blipRun);
        const rivalNear = this.patrols.some((q) => q.crew !== j.crew && Math.hypot(q.x - p.x, q.z - p.z) < 15);
        if (Math.hypot(p.x - bx, p.z - bz) < 10) {
          this.runs++;
          this.game.bus.emit('cash', { amount: j.pay, reason: 'turf crate run' });
          if (rivalNear) this.game.bus.emit('crime', { kind: 'turfRival', heat: 100, position: p });
          this.game.bus.emit('toast', { big: 'DELIVERED', small: `+$${j.pay}${rivalNear ? ' · rivals saw you (+1 star)' : ''}` });
          this.game.bus.emit('mission', { kind: 'pass', id: 'turf-run', text: 'Delivered' });
          this.job = null; this.cooldown = COOLDOWN_SECS;
        } else if (j.t <= 0) {
          this.game.bus.emit('toast', { big: 'RUN LATE', small: 'The crate came back — no pay' });
          this.game.bus.emit('mission', { kind: 'fail', id: 'turf-run', text: 'Late' });
          this.job = null;
        }
      } else {
        const [cx, cz] = this.checkpointPos(j.step);
        this.blipDef.x = cx; this.blipDef.z = cz;
        this.game.frameBlips.push(this.blipDef);
        const d = Math.hypot(p.x - cx, p.z - cz);
        if (d < 4 && g.input.down('KeyE')) {
          j.hold += dt;
          if (j.hold >= 3) {
            j.hold = 0; j.step++;
            if (j.step >= 4) {
              this.defences++;
              this.game.bus.emit('cash', { amount: j.pay, reason: 'turf defence' });
              this.game.bus.emit('toast', { big: 'BLOCK DEFENDED', small: `+$${j.pay}` });
              this.game.bus.emit('mission', { kind: 'pass', id: 'turf-defence', text: 'Defended' });
              this.job = null; this.cooldown = COOLDOWN_SECS;
            } else this.game.bus.emit('toast', { big: 'CHECKPOINT ' + j.step + '/4', small: 'Next marker in order' });
          }
        } else j.hold = 0;
        if (j.t <= 0 && this.job) {
          this.game.bus.emit('toast', { big: 'DEFENCE FAILED', small: 'Out of time — the block is lost' });
          if (this.war) this.flip(this.war.block, this.blocks[this.war.block].challenger, 'Defence failed');
          this.job = null;
        }
      }
    }
    // Player claim: meter fills while standing inside the block on foot.
    if (this.claim) {
      const c = this.claim;
      const [x, z] = BLOCKS[c.block];
      this.blipClaim.x = x; this.blipClaim.z = z; this.blipClaim.color = CREWS[c.crew].css;
      this.game.frameBlips.push(this.blipClaim);
      const inside = !g.player.vehicle && Math.hypot(p.x - x, p.z - z) < R;
      if (inside) c.meter += dt;
      else c.meter = Math.max(0, c.meter - CLAIM_DECAY * dt);
      // A rival (owner-crew) patrol close to the player breaks the hold: -10 s.
      if (inside && this.rivalHitCd <= 0) {
        for (const q of this.patrols) {
          if (q.crew === this.blocks[c.block].owner && Math.hypot(q.x - p.x, q.z - p.z) < 8) {
            this.rivalHitCd = RIVAL_HIT_CD;
            c.meter = Math.max(0, c.meter - RIVAL_HIT_SECS);
            this.game.shake = Math.max(this.game.shake, 0.04);
            this.game.bus.emit('toast', { big: 'RIVAL BROKE YOUR HOLD', small: `-${RIVAL_HIT_SECS}s on the claim meter` });
            break;
          }
        }
      }
      if (c.meter >= CLAIM_SECS) {
        this.claim = null; this.flips++; this.claimCooldown = CLAIM_COOLDOWN; this.setHud('');
        this.flip(c.block, c.crew, `Player held the block`);
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'turf claim' });
        this.game.bus.emit('toast', { big: 'BLOCK FLIPPED', small: `+${PAY.job} dollars - ${CREWS[c.crew].name} own it now` });
        this.game.bus.emit('mission', { kind: 'pass', id: 'turf-claim', text: 'Block flipped' });
      } else if (c.meter <= 0 && !inside) {
        this.cancelClaim('You left the block');
      } else {
        const pct = Math.min(100, Math.round((c.meter / CLAIM_SECS) * 100));
        this.setHud(`HOLD ${CREWS[c.crew].name.toUpperCase()} ${pct}% - ${Math.ceil(CLAIM_SECS - c.meter)}s left`);
      }
    } else if (!this.job) this.setHud('');
    // Claim ring: active claim, else the nearest contested block in range.
    if (this.claim) {
      const [x, z] = BLOCKS[this.claim.block];
      this.claimRing.set(x, 0.06, z, R * (1 + 0.02 * Math.sin(g.time * 4)));
      this.claimRing.setColor(CREWS[this.claim.crew].color);
      this.claimRing.setVisible(true);
    } else {
      let shown = -1;
      for (let bi = 0; bi < BLOCKS.length; bi++) {
        if (Math.hypot(p.x - BLOCKS[bi][0], p.z - BLOCKS[bi][1]) < R && this.isContested(bi, p)) { shown = bi; break; }
      }
      if (shown >= 0) {
        this.claimRing.set(BLOCKS[shown][0], 0.06, BLOCKS[shown][1], R);
        this.claimRing.setColor(CREWS[this.blocks[shown].challenger].color);
        this.claimRing.setVisible(true);
      } else this.claimRing.setVisible(false);
    }
    if (this.war) { this.blipWar.x = BLOCKS[this.war.block][0]; this.blipWar.z = BLOCKS[this.war.block][1]; this.game.frameBlips.push(this.blipWar); }
  }
}
