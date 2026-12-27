/**
 * S1935 - Poster War: paste over, peel off, wind decides.
 * 14:00-22:00, on foot, at the x = 328 sidewalk by (339, -140). A 3-minute
 * war over 6 walls: paste 4 and hold them at the horn for PAY.gig. Your
 * paste holds only in calm air - a gust peels the OLDEST poster first
 * (exposed walls before sheltered ones), costing 10 s, so re-paste after
 * every gust and favour the canopied walls. Pasting over a rival poster
 * steals its wall; rival posters peel the same way. A rival catching you
 * within 3 m costs 10 s and 10 heat. City weather (`game.weather`) and
 * city peds (`game.pedestrians`) are probed with `?.`; the 3 rivals and
 * 2 onlookers are local CharacterModels, so the war never depends on them.
 * One merged wall batch, one poster batch (R3), one blip, 1 Hz gust check.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 328, CZ = -140;
const HOME_X = 339, HOME_Z = -140; // stall, 11 m off the x = 328 road centre
const WALL_X = 339.4;
const NEAR = 300;
const WAR = 180, NEED = 4;
const OPEN_H = 14, CLOSE_H = 22;
const PLAYER_COL = 0xffc837, RIVAL_COL = 0xff2d95, BLANK_COL = 0x9aa0a6;
const WALL_Z = [-10, 0, 10, 20, 30, 40];
const _m = new THREE.Matrix4();
const _col = new THREE.Color();

interface Wall { z: number; sheltered: boolean; owner: 0 | 1 | 2; pastedAt: number; ring: InstHandle; }
interface Rival { m: CharacterModel; x: number; z: number; target: number; pasteT: number; fleeT: number; lastCatch: number; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  return tint(g.toNonIndexed().translate(x, y, z), hex);
}

export class PosterWar implements System {
  static anchor = { x: HOME_X, z: HOME_Z, r: 140 };
  private group = new THREE.Group();
  private walls: Wall[] = [];
  private rivals: Rival[] = [];
  private posters!: InstBatch; // run-only walls
  private staticPosters!: InstBatch; // always-visible walls
  private wallGeo: THREE.BufferGeometry | null = null;
  private runWallGeo: THREE.BufferGeometry | null = null;
  private runWallMesh: THREE.Mesh | null = null;
  private colGeo: THREE.BufferGeometry | null = null;
  private runPosterIdx = new Map<number, number>(); // wall index -> index in posters batch
  private homeRing!: InstHandle;
  private blip: Blip = { x: HOME_X, z: HOME_Z, color: '#ffc837', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private left = 0;
  private wins = 0;
  private cityPeds = 0;
  private hzAcc = 0;
  private lastGust = 0;
  private gustFlash = 0;
  private windSpeed = 0;

  constructor(private game: Game) {
    (game as any).posterWar = this;
    // Verify the optional city systems first (R17); local rivals guarantee the war anyway.
    try { this.cityPeds = Array.isArray((game as any).pedestrians?.peds) ? (game as any).pedestrians.peds.length : 0; } catch { this.cityPeds = 0; }
    void (game as any).weather?.wind; void game.player?.position;
    this.group.name = 'poster-war';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-poster-war') ?? '{}').wins) || 0; } catch { /* first run */ }
    this.buildDressing();
    this.buildWalls();
    for (let i = 0; i < 3; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('gang', i % 2 === 1, () => 0.61 + i * 0.17));
      m.object.visible = false;
      this.group.add(m.object);
      this.rivals.push({ m, x: HOME_X + 2, z: HOME_Z + i * 4 - 4, target: -1, pasteT: 0, fleeT: 0, lastCatch: -99 });
    }
    for (let i = 0; i < 2; i++) { // onlookers at the stall
      const m = new CharacterModel(MODELS[i ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i === 1, () => 0.23 + i * 0.31));
      m.object.position.set(HOME_X - 1.5 + i * 1.2, 0, HOME_Z + 2.4);
      m.object.rotation.y = Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
    }
    this.homeRing = inst.add('ring', { x: HOME_X, y: 0.06, z: HOME_Z, scale: 3, color: PLAYER_COL, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endWar(false, 'You went down'); });
  }

  private buildDressing() {
    props.add(this.group, 'stall', { x: HOME_X, z: HOME_Z, rotY: -Math.PI / 2, text: 'POSTER WAR', color: 0xffc837 });
    props.add(this.group, 'neon', { x: HOME_X, y: 4.2, z: HOME_Z, rotY: -Math.PI / 2, text: 'PASTE', color: 0xff5fa2 });
    props.add(this.group, 'lamp', { x: HOME_X - 1.5, z: HOME_Z - 7 });
    props.add(this.group, 'crates', { x: HOME_X - 1, z: HOME_Z + 4.5, rotY: 0.25, color: 0xffc837 });
    props.add(this.group, 'barrels', { x: HOME_X - 1.5, z: HOME_Z + 8, rotY: -0.3, color: 0xff2d95 });
    props.add(this.group, 'bench', { x: HOME_X - 1.5, z: HOME_Z - 12, rotY: Math.PI / 2 });
    props.add(this.group, 'cones', { x: HOME_X - 2.2, z: HOME_Z + 1.5, rotY: Math.PI / 2 });
  }

  private wallPartsFor(indices: number[]): THREE.BufferGeometry[] {
    const parts: THREE.BufferGeometry[] = [];
    for (const i of indices) {
      const z = CZ + WALL_Z[i], sheltered = i % 2 === 0;
      parts.push(part(new THREE.BoxGeometry(0.35, 2.6, 6.4), WALL_X, 1.3, z, 0x8a8f96));
      parts.push(part(new THREE.BoxGeometry(0.5, 0.35, 6.8), WALL_X, 2.75, z, 0x5a5f66));
      parts.push(part(new THREE.BoxGeometry(1.1, 0.18, 7.4), WALL_X, 0.09, z, 0x3d444c));
      parts.push(part(new THREE.BoxGeometry(0.12, 0.12, 6.4), WALL_X - 0.25, 2.45, z, 0xffd23f));
      if (sheltered) { // canopy: the visual cue that this wall resists gusts
        parts.push(part(new THREE.BoxGeometry(2.4, 0.12, 7), WALL_X - 0.9, 3.05, z, 0xc23b3b));
        parts.push(part(new THREE.BoxGeometry(0.14, 3.05, 0.14), WALL_X - 2, 1.52, z - 3.2, 0x6b4a2a));
        parts.push(part(new THREE.BoxGeometry(0.14, 3.05, 0.14), WALL_X - 2, 1.52, z + 3.2, 0x6b4a2a));
      }
    }
    return parts;
  }

  private buildWalls() {
    // Two walls always stand (i=0,2); the other four are run only.
    const staticParts = this.wallPartsFor([0, 2]);
    const sGeo = mergeGeometries(staticParts, false);
    staticParts.forEach((g) => g.dispose());
    if (sGeo) {
      this.wallGeo = sGeo;
      const mesh = new THREE.Mesh(sGeo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    const runParts = this.wallPartsFor([1, 3, 4, 5]);
    const rGeo = mergeGeometries(runParts, false);
    runParts.forEach((g) => g.dispose());
    if (rGeo) {
      this.runWallGeo = rGeo;
      this.runWallMesh = new THREE.Mesh(rGeo, mats.std({ vertexColors: true, roughness: 0.85 }));
      this.runWallMesh.castShadow = false; this.runWallMesh.receiveShadow = true;
      this.runWallMesh.visible = false;
      this.group.add(this.runWallMesh);
    }
    this.staticPosters = inst.batch('box', 2, { owner: this.group, base: new THREE.Matrix4().makeScale(0.08, 1.5, 4.6), color: BLANK_COL });
    this.posters = inst.batch('box', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.08, 1.5, 4.6), color: BLANK_COL });
    this.posters.visible = false;
    let si = 0, ri = 0;
    for (let i = 0; i < WALL_Z.length; i++) {
      const z = CZ + WALL_Z[i];
      const isStatic = i === 0 || i === 2;
      const batch = isStatic ? this.staticPosters : this.posters;
      const idx = isStatic ? si++ : ri++;
      if (!isStatic) this.runPosterIdx.set(i, idx);
      _m.makeTranslation(WALL_X - 0.24, 1.35, z);
      batch.setMatrixAt(idx, _m);
      const ring = inst.add('ring', { x: WALL_X - 1.4, y: 0.06, z, scale: 3.4, color: PLAYER_COL, owner: this.group, visible: false });
      this.walls.push({ z, sheltered: i % 2 === 0, owner: 0, pastedAt: 0, ring });
    }
    this.paintIdle();
    this.buildColumns();
  }

  // Hero, always visible: two round advertising columns 3.4 m high in dark green
  // with a dome and brass ring, layered torn posters, a ladder and paste bucket.
  private buildColumns() {
    const parts: THREE.BufferGeometry[] = [];
    const muted = [0xc9b18a, 0x9aa8a0, 0xb88a72, 0x7a8ba8, 0xd8cfae, 0xa89a8a];
    for (const cz of [-140, -100]) {
      parts.push(part(new THREE.CylinderGeometry(0.45, 0.5, 3.4, 14), 339, 1.7, cz, 0x3f5a47));
      parts.push(part(new THREE.SphereGeometry(0.48, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), 339, 3.4, cz, 0x35503e));
      parts.push(part(new THREE.TorusGeometry(0.47, 0.03, 8, 20).rotateX(Math.PI / 2), 339, 2.6, cz, 0xb8924e));
      parts.push(part(new THREE.CylinderGeometry(0.55, 0.6, 0.14, 14), 339, 0.07, cz, 0x4a525c));
      for (let k = 0; k < 6; k++) { // torn poster layers round the column
        const a = (k / 6) * Math.PI * 2 + cz * 0.1;
        const px = 339 + Math.sin(a) * 0.48, pz = cz + Math.cos(a) * 0.48;
        parts.push(part(new THREE.BoxGeometry(0.05, 0.85, 0.55).rotateY(a).rotateZ((k % 2 ? 1 : -1) * 0.06), px, 0.7 + (k % 3) * 0.75, pz, muted[k % muted.length]));
        parts.push(part(new THREE.BoxGeometry(0.06, 0.3, 0.4).rotateY(a).rotateZ(0.1), px + Math.sin(a) * 0.02, 1.15 + (k % 3) * 0.75, pz + Math.cos(a) * 0.02, muted[(k + 3) % muted.length]));
      }
    }
    // ladder leaning at the south column + bucket of paste
    for (const dx of [-0.28, 0.28]) parts.push(part(new THREE.CylinderGeometry(0.035, 0.035, 3.6, 8).rotateX(-0.28), 338.2 + dx, 1.7, -138.6, 0x6b4a33));
    for (let r = 0; r < 5; r++) parts.push(part(new THREE.CylinderGeometry(0.03, 0.03, 0.56, 8).rotateZ(Math.PI / 2), 338.2, 0.5 + r * 0.65, -138.55 - r * 0.16, 0x54382a));
    parts.push(part(new THREE.CylinderGeometry(0.22, 0.18, 0.32, 10), 337.6, 0.16, -139.4, 0x8a8578));
    parts.push(part(new THREE.CylinderGeometry(0.19, 0.19, 0.03, 10), 337.6, 0.33, -139.4, 0xefe4cc));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.colGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private paintIdle() {
    for (let i = 0; i < this.walls.length; i++) {
      this.walls[i].owner = i === 1 || i === 4 ? 2 : 0;
      this.walls[i].pastedAt = 0;
    }
    this.refreshPosters();
  }

  private refreshPosters() {
    for (let i = 0; i < this.walls.length; i++) {
      const w = this.walls[i];
      const hex = w.owner === 1 ? PLAYER_COL : w.owner === 2 ? RIVAL_COL : BLANK_COL;
      if (i === 0 || i === 2) this.staticPosters.setColorAt(i === 0 ? 0 : 1, _col.setHex(hex));
      else this.posters.setColorAt(this.runPosterIdx.get(i) ?? 0, _col.setHex(hex));
    }
  }

  private counts(): [number, number] {
    let p = 0, r = 0;
    for (const w of this.walls) { if (w.owner === 1) p++; else if (w.owner === 2) r++; }
    return [p, r];
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  start() { this.startWar(); }

  private startWar() {
    if (this.live || this.game.dead || this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('POSTER WAR CLOSED', `Opens ${OPEN_H}:00 - ${CLOSE_H}:00`); return; }
    this.live = true; this.left = WAR; this.lastGust = this.game.time; this.gustFlash = 0;
    if (this.runWallMesh) this.runWallMesh.visible = true;
    if (this.posters) this.posters.visible = true;
    for (const w of this.walls) { w.owner = 0; w.pastedAt = 0; w.ring.setColor(PLAYER_COL); w.ring.setVisible(true); }
    this.refreshPosters();
    for (let i = 0; i < this.rivals.length; i++) {
      const r = this.rivals[i];
      r.x = HOME_X + 2; r.z = HOME_Z + i * 4 - 4; r.target = -1; r.pasteT = 0; r.fleeT = 0; r.lastCatch = -99;
      r.m.object.position.set(r.x, 0, r.z); r.m.object.visible = true;
      r.m.whenReady.then(() => r.m.play('idle', 0)).catch(() => {});
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'poster-war', text: `Poster War: hold ${NEED} walls at the horn - gusts peel the oldest first` });
    this.game.hud.toast('POSTER WAR', `Hold ${NEED} of 6 walls for 3 minutes - sheltered walls resist gusts`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: new THREE.Vector3(HOME_X, 1, HOME_Z) });
  }

  private paste(i: number) {
    if (!this.live || this.game.dead || this.game.player.vehicle) return;
    const w = this.walls[i]; if (!w) return;
    const stolen = w.owner === 2, wasMine = w.owner === 1;
    w.owner = 1; w.pastedAt = this.game.time;
    w.ring.setColor(0x3cdc5a);
    this.refreshPosters();
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'poster-war', text: `Wall ${i + 1} ${stolen ? 'stolen from rival' : wasMine ? 're-pasted' : 'pasted'}${w.sheltered ? ' (sheltered)' : ''}` });
    this.game.hud.toast(stolen ? 'WALL STOLEN' : wasMine ? 'RE-PASTED' : 'PASTED', `Wall ${i + 1}${w.sheltered ? ' - sheltered, gusts spare it last' : ' - exposed, gust bait'} - ${this.counts()[0]}/${NEED} walls`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(WALL_X - 1.4, 1.3, w.z) });
  }

  private endWar(won: boolean, why: string) {
    if (!this.live) return;
    this.live = false; this.gustFlash = 0;
    if (this.runWallMesh) this.runWallMesh.visible = false;
    if (this.posters) this.posters.visible = false;
    const [p, r] = this.counts();
    for (const w of this.walls) w.ring.setVisible(false);
    for (const rv of this.rivals) { rv.target = -1; rv.m.object.visible = false; }
    if (won && p >= NEED) {
      this.wins++;
      try { localStorage.setItem('havocbay-poster-war', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'poster war: corner held' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'poster-war', text: `Held ${p} walls through the gusts - +${PAY.gig} dollars` });
      this.game.hud.toast('CORNER HELD!', `${why} - ${p} walls at the horn - +${PAY.gig} dollars gig`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'poster-war' });
      this.game.hud.toast('POSTER WAR LOST', `${why} - ${p} of ${NEED} walls held - rival ${r}`);
    }
    this.setHud(''); this.paintIdle();
  }

  private gust() {
    let best = -1, bestAge = Infinity;
    for (let pass = 0; pass < 2; pass++) { // exposed (odd) walls first, then sheltered
      for (let i = 0; i < this.walls.length; i++) {
        const w = this.walls[i];
        if (w.owner !== 1 || w.sheltered === (pass === 0)) continue;
        if (w.pastedAt < bestAge) { bestAge = w.pastedAt; best = i; }
      }
      if (best >= 0) break;
    }
    if (best < 0) return; // no player poster to peel
    const w = this.walls[best];
    w.owner = 0; w.pastedAt = 0; w.ring.setColor(0xff4444);
    this.refreshPosters();
    this.left = Math.max(0, this.left - 10);
    this.gustFlash = 1.2;
    this.game.hud.toast('GUST PEEL!', `Wind tore wall ${best + 1} - oldest poster first - -10 s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/cancel_001.ogg', { volume: 0.55, position: new THREE.Vector3(WALL_X - 1.4, 1.3, w.z) });
    if (this.left <= 0) this.endWar(false, 'Gusts took the clock');
  }

  private hzTick() {
    try { this.cityPeds = Array.isArray((this.game as any).pedestrians?.peds) ? (this.game as any).pedestrians.peds.length : 0; } catch { /* optional */ }
    if (!this.live) return;
    this.left -= 1;
    // Wind from the city weather when present, else a local breeze model.
    const w = (this.game as any).weather;
    this.windSpeed = (w?.wind && typeof w.wind.length === 'function') ? w.wind.length()
      : Math.max(0.5, 2.2 + 1.7 * Math.sin(this.game.time * 0.11) + 0.8 * Math.sin(this.game.time * 0.53));
    const sinceGust = this.game.time - this.lastGust;
    const p = this.game.player.position;
    const nearWalls = (p.x - HOME_X) ** 2 + (p.z - HOME_Z) ** 2 < 90 * 90;
    if (nearWalls && (this.windSpeed > 7.5 || sinceGust > (this.windSpeed > 3.5 ? 12 : 18))) {
      this.lastGust = this.game.time; this.gust();
    }
    // Rival catch: within 3 m, once per 6 s per rival.
    for (const rv of this.rivals) {
      const dx = rv.x - p.x, dz = rv.z - p.z;
      if (dx * dx + dz * dz < 9 && rv.fleeT <= 0 && this.game.time - rv.lastCatch > 6) {
        rv.lastCatch = this.game.time; rv.fleeT = 5;
        this.left = Math.max(0, this.left - 10);
        try { this.game.wanted.addHeat(10); } catch { /* wanted optional */ }
        this.game.hud.toast('RIVAL CAUGHT YOU', 'Spotted within 3 m - -10 s and +10 heat');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/cancel_001.ogg', { volume: 0.5, position: new THREE.Vector3(rv.x, 1, rv.z) });
      }
    }
    if (this.left <= 0) { const [pc] = this.counts(); this.endWar(pc >= NEED, pc >= NEED ? 'Horn - walls held' : 'Time up'); }
  }

  private assignTargets() {
    const taken = new Set<number>();
    for (const r of this.rivals) if (r.target >= 0) taken.add(r.target);
    for (const r of this.rivals) {
      if (r.fleeT > 0) { r.target = -1; continue; }
      const cur = this.walls[r.target];
      if (cur && cur.owner !== 0) continue; // keep working this wall
      let best = -1, bestAge = Infinity;
      for (let i = 0; i < this.walls.length; i++) { // oldest player poster first
        const w = this.walls[i];
        if (!taken.has(i) && w.owner === 1 && w.pastedAt < bestAge) { best = i; bestAge = w.pastedAt; }
      }
      if (best < 0) for (let i = 0; i < this.walls.length; i++) { // else nearest blank / rival wall
        if (taken.has(i) || this.walls[i].owner !== 0) continue;
        const d = (this.walls[i].z - r.z) ** 2;
        if (d < 10000 && (best < 0 || d < (this.walls[best].z - r.z) ** 2)) best = i;
      }
      r.target = best; if (best >= 0) taken.add(best);
    }
  }

  private stepRival(r: Rival, dt: number) {
    const p = this.game.player.position;
    let tx = r.x, tz = r.z, speed = 0;
    if (r.fleeT > 0) {
      r.fleeT -= dt;
      const dx = r.x - p.x, dz = r.z - p.z, len = Math.hypot(dx, dz) || 1;
      tx = r.x + (dx / len) * 6; tz = r.z + (dz / len) * 6; speed = 3.6;
    } else if (r.target >= 0) {
      const w = this.walls[r.target];
      tx = WALL_X - 1.4; tz = w.z; speed = 3.2;
    }
    const dx = tx - r.x, dz = tz - r.z, dist = Math.hypot(dx, dz);
    if (dist > 0.15) {
      const step = Math.min(dist, speed * dt);
      r.x += (dx / dist) * step; r.z += (dz / dist) * step;
      r.m.object.rotation.y = Math.atan2(dx, dz);
    }
    r.m.object.position.set(r.x, 0, r.z);
    r.m.locomote(speed); r.m.update(dt);
    if (r.target >= 0 && dist < 1.8) {
      const w = this.walls[r.target];
      r.pasteT += dt;
      if (r.pasteT >= 2.5) {
        r.pasteT = 0;
        if (w.owner !== 2) {
          const stole = w.owner === 1;
          w.owner = 2; w.pastedAt = this.game.time;
          this.refreshPosters();
          if (stole) this.game.hud.toast('RIVAL STOLE A WALL', `Wall ${r.target + 1} re-pasted pink - steal it back`);
        }
        r.target = -1;
      }
    } else r.pasteT = Math.max(0, r.pasteT - dt * 2);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - HOME_X) ** 2 + (cam.z - HOME_Z) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const inHours = this.open();
    if (onFoot && !this.live && (p.x - HOME_X) ** 2 + (p.z - HOME_Z) ** 2 < 20) {
      (this.game as any).interact?.offer({
        id: 'poster-war-start', x: HOME_X, y: 1, z: HOME_Z, r: 4.5, priority: 3,
        label: inHours ? `Start Poster War - hold ${NEED} walls, ${WAR / 60} min, ${PAY.gig} dollars` : `Poster War opens ${OPEN_H}:00-${CLOSE_H}:00`,
        act: () => this.startWar(),
      });
    }
    if (this.live) {
      for (let i = 0; i < this.walls.length; i++) {
        const w = this.walls[i];
        if (onFoot && (p.x - (WALL_X - 1.4)) ** 2 + (p.z - w.z) ** 2 < 20.25) {
          (this.game as any).interact?.offer({
            id: `poster-war-wall-${i}`, x: WALL_X - 1.4, y: 1.3, z: w.z, r: 4.5, priority: 3, hold: 1.2,
            label: w.owner === 1 ? `Re-paste wall ${i + 1} - reset its age${w.sheltered ? ' (sheltered)' : ''}` : w.owner === 2 ? `Paste over rival wall ${i + 1} - steal it${w.sheltered ? ' (sheltered)' : ''}` : `Paste wall ${i + 1}${w.sheltered ? ' (sheltered)' : ''}`,
            act: () => this.paste(i),
          });
        }
      }
      this.assignTargets();
      for (const r of this.rivals) if (r.m.object.visible) this.stepRival(r, d);
      let bi = -1, bd = Infinity;
      for (let i = 0; i < this.walls.length; i++) {
        if (this.walls[i].owner === 1) continue;
        const dd = (p.x - WALL_X) ** 2 + (p.z - this.walls[i].z) ** 2;
        if (dd < bd) { bd = dd; bi = i; }
      }
      if (bi >= 0) { this.blip.x = WALL_X - 1.4; this.blip.z = this.walls[bi].z; }
      else { this.blip.x = HOME_X; this.blip.z = HOME_Z; }
      this.game.frameBlips.push(this.blip);
      const [pc] = this.counts();
      const mm = Math.floor(Math.max(0, this.left) / 60), ss = String(Math.ceil(Math.max(0, this.left)) % 60).padStart(2, '0');
      this.setHud(this.gustFlash > 0 ? `GUST! ${pc}/${NEED} walls - ${mm}:${ss} left` : `POSTER WAR ${pc}/${NEED} walls - ${mm}:${ss} left - wind ${this.windSpeed.toFixed(0)} m/s`);
      if (this.gustFlash > 0) this.gustFlash -= d;
    } else {
      if (inHours && onFoot && (p.x - HOME_X) ** 2 + (p.z - HOME_Z) ** 2 < 20) {
        this.setHud(`Poster War - hold ${NEED} walls through the gusts, ${PAY.gig} dollars`);
      } else this.setHud('');
      if (inHours) { this.blip.x = HOME_X; this.blip.z = HOME_Z; this.game.frameBlips.push(this.blip); }
    }
    this.hzAcc += dt;
    if (this.hzAcc >= 1) { this.hzAcc = 0; this.hzTick(); }
  }

  busy(): boolean { return this.live; }
  stop() { this.endWar(false, 'War called off'); }
  cancel() { this.stop(); }

  debug() {
    const [p, r] = this.counts();
    return { active: this.live, visible: this.group.visible, playerWalls: p, rivalWalls: r, need: NEED, left: Math.max(0, Math.ceil(this.left)), windSpeed: +this.windSpeed.toFixed(1), wins: this.wins, cityPeds: this.cityPeds, rivals: this.rivals.length, open: this.open() };
  }

  dispose() {
    this.disposed = true; this.live = false;
    this.game.gfx.scene.remove(this.group);
    this.wallGeo?.dispose(); this.wallGeo = null;
    this.runWallGeo?.dispose(); this.runWallGeo = null;
    this.colGeo?.dispose(); this.colGeo = null;
    this.posters?.dispose(); this.staticPosters?.dispose();
    for (const w of this.walls) w.ring.remove();
    this.walls.length = 0; this.rivals.length = 0;
    this.homeRing?.remove();
    this.hud?.remove();
    delete (this.game as any).posterWar;
  }
}
