/**
 * S581 / S1657 - Ferry Fare Runner. Ride free, outrun the conductor.
 * An interact offer at the ferry quay (262, 560) boards the next docked
 * FerryFleet boat for free and starts a 3-minute fare run. Four conductor
 * peds patrol the deck in ferry-local space; hide within 6 m of a cabin
 * marker to break sight. Each dock-to-dock leg the ferry completes while
 * you are aboard is a safe crossing - land 4 for PAY.job. Being cornered
 * (a conductor within 2.3 m while you are in the open for 0.9 s) costs
 * PAY.job as a fine and +100 heat. S1657: the deck rocks on a 10 s cycle,
 * a passenger rides the deck and their mood rides the rocking - sprinting
 * around, rough water and conductor chases sour them, hiding and calming
 * them steadies them. Keep the mood at 0.5 or better all run and the
 * smooth-crossing tip pays PAY.job twice. If FerryFleet has no docked
 * boat, a local fallback ferry shuttles the quay instead. Reuses
 * FerryFleet boats and the shared CharacterModel pool; one SharedInst
 * ring marks the nearest cabin.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const QUAY = { x: 262, z: 560 };
const LOCAL = { x: 302, z0: 652, z1: 716 }; // the water the stand-in shuttle keeps to, east of the carnival deck
const PIER = { x: 262, z: 640 };
const RUN_TIME = 180;
const GOAL = 4;
const HIDE_R = 6;
const CATCH_R = 2.3;
const CATCH_TIME = 0.9;
const FAR = 600;
const ROCK_PERIOD = 10;          // seconds per deck-rock cycle
const TIP_MOOD = 0.5;            // min mood for the double smooth-crossing tip
const PASSENGER: { lx: number; lz: number } = { lx: -1.4, lz: -1.5 };

// Deck-local cabin centres (lx across the 6.4 m beam, lz along the 19 m hull).
const CABINS: { lx: number; lz: number }[] = [
  { lx: -2.1, lz: -6.4 }, { lx: 2.1, lz: -6.4 },
  { lx: -2.1, lz: 6.4 }, { lx: 2.1, lz: 6.4 },
];
// Patrol waypoints: deck ends, mid-deck and between cabins.
const WAYPOINTS: { lx: number; lz: number }[] = [
  { lx: 0, lz: -8 }, { lx: -2.6, lz: -3.4 }, { lx: 2.6, lz: -3.4 },
  { lx: 0, lz: 0 }, { lx: 2.6, lz: 3.4 }, { lx: -2.6, lz: 3.4 }, { lx: 0, lz: 8 },
];

interface FerryLike { x: number; z: number; yaw: number; state: string; seg: number; dir: number }
interface Conductor {
  model: CharacterModel;
  lx: number; lz: number;
  wp: number; speed: number; chase: boolean;
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class FerryFare implements System {
  static anchor = { x: 262, z: 600, r: 140 };

  private group = new THREE.Group();
  private deck = new THREE.Group();
  private ring!: InstHandle;
  private moodOrb!: InstHandle;
  private localMesh: THREE.Group | null = null;
  private localFerry: FerryLike | null = null;
  private passenger: CharacterModel | null = null;
  private hud: HTMLDivElement;
  private lastHud = '';
  private disposed = false;

  private running = false;
  private ferryIdx = -1; // -2 = local fallback ferry
  private mood = 0.8; private minMood = 1; private rockPhase = 0; private rockAmp = 0.3;
  private prevRockX = 0; private rough = 0; private calmCd = 0; private moodBucket = 2; private barkCd = 0;
  private prevLocal = { lx: 0, lz: 0 }; private playerSpeed = 0;
  private prevSeg = -1;
  private prevFx = 0; private prevFz = 0;
  private safe = 0;
  private timeLeft = 0;
  private catchT = 0;
  private hidden = false;
  private conductors: Conductor[] = [];
  private visible = false;
  private blip: { x: number; z: number; color: string; size?: number } = { x: QUAY.x, z: QUAY.z, color: '#2fb8c8', size: 9 };

  constructor(private game: Game) {
    (game as any).ferryFare = this;
    this.group.name = 'ferry-fare';
    this.deck.name = 'ferry-fare-deck';
    this.deck.visible = false;
    this.group.add(this.deck);
    this.game.gfx.scene.add(this.group);
    this.buildQuay();
    this.buildDeck();
    this.ring = inst.add('ring', { x: QUAY.x, y: 0.1, z: QUAY.z, scale: 5, color: 0xffd23f, owner: this.group, visible: false });
    this.moodOrb = inst.add('orb', { x: QUAY.x, y: 3, z: QUAY.z, scale: 0.28, color: 0x3cdc5a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.endRun(false, 'Busted - run over'); });
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.visible, running: this.running, safe: this.safe,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), hidden: this.hidden, ferry: this.ferryIdx,
      conductors: this.conductors.length, mood: +this.mood.toFixed(2), minMood: +this.minMood.toFixed(2),
      rough: +this.rough.toFixed(2), rockAmp: +this.rockAmp.toFixed(2), localFerry: this.ferryIdx === -2 };
  }

  // ------------------------------------------------------------- helpers
  private ferries(): FerryLike[] {
    try {
      const ff = this.game.feature<{ ferries?: FerryLike[] }>('FerryFleet');
      if (Array.isArray(ff?.ferries)) return ff.ferries;
      const f = (this.game as any).ferries?.ferries as FerryLike[] | undefined; return f ?? [];
    } catch { return []; }
  }
  private ferry(): FerryLike | null {
    if (this.ferryIdx === -2) return this.localFerry;
    const l = this.ferries(); return this.ferryIdx >= 0 ? l[this.ferryIdx] ?? null : null;
  }
  private waterY(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch { /* no water table */ }
    return -0.6;
  }
  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* */ }
    return 0.2;
  }
  private toWorld(f: FerryLike, lx: number, lz: number): { x: number; z: number } {
    const s = Math.sin(f.yaw), c = Math.cos(f.yaw);
    return { x: f.x + s * lz + c * lx, z: f.z + c * lz - s * lx };
  }
  private toLocal(f: FerryLike, x: number, z: number): { lx: number; lz: number } {
    const dx = x - f.x, dz = z - f.z, s = Math.sin(f.yaw), c = Math.cos(f.yaw);
    return { lx: c * dx - s * dz, lz: s * dx + c * dz };
  }
  private scanLand(x: number, z: number): { x: number; z: number } {
    for (let ring = 4; ring <= 90; ring += 6) for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2, lx = x + Math.cos(a) * ring, lz = z + Math.sin(a) * ring;
      let water = true;
      try { water = this.game.city.isWater(lx, lz); } catch { /* assume land */ }
      if (!water) return { x: lx, z: lz };
    }
    return { x: PIER.x, z: PIER.z };
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  // ------------------------------------------------------------- building
  private buildQuay() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex));
    };
    const gy = this.ground(QUAY.x, QUAY.z);
    box(QUAY.x, gy + 1.1, QUAY.z, 3.4, 2.2, 2.6, 0x2fb8c8);            // ticket booth
    box(QUAY.x, gy + 2.35, QUAY.z, 3.9, 0.3, 3.1, 0xffd23f);          // booth roof
    box(QUAY.x, gy + 1.3, QUAY.z + 1.35, 3.0, 0.9, 0.12, 0xffe9a8);    // serving window glow
    box(QUAY.x - 4, gy + 1.4, QUAY.z, 0.4, 2.8, 0.4, 0x3a3c40);       // sign posts
    box(QUAY.x + 4, gy + 1.4, QUAY.z, 0.4, 2.8, 0.4, 0x3a3c40);
    box(QUAY.x, gy + 3.0, QUAY.z, 8.6, 0.7, 0.3, 0x1a7a8a);           // FERRY FARE sign board
    box(QUAY.x, gy + 0.15, QUAY.z + 3, 6, 0.3, 0.4, 0xd8262c);        // red carpet strip
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.name = 'ferry-fare-quay'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildDeck() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (lx: number, y: number, lz: number, w: number, h: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(lx, y, lz); parts.push(tint(g.toNonIndexed(), hex));
    };
    for (const c of CABINS) {
      box(c.lx, 1.1, c.lz, 2.8, 2.2, 3.2, 0xe8eef2);                 // cabin shell
      box(c.lx, 2.3, c.lz, 3.1, 0.22, 3.5, 0xe07b26);               // roof trim
      box(c.lx, 1.35, c.lz + (c.lz < 0 ? 1.65 : -1.65), 2.0, 0.9, 0.12, 0xffe9a8); // lit window (deck side)
      box(c.lx, 1.35, c.lz, 0.9, 1.0, 0.1, 0x3a5a6e);               // door
    }
    box(0, 1.6, 0, 1.2, 3.2, 1.2, 0x2a6f7a);                        // central ticket pole
    box(0, 3.3, 0, 1.8, 0.3, 1.8, 0xffd23f);
    props.add(this.deck, 'bench', { x: PASSENGER.lx, y: 0, z: PASSENGER.lz, rotY: 0, scale: 0.9 }); // passenger bench
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.name = 'ferry-fare-cabins'; mesh.castShadow = false;
    this.deck.add(mesh);
  }

  private spawnConductors() {
    if (this.conductors.length) return;
    for (let i = 0; i < 4; i++) {
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook('worker', i % 2 === 1, () => 0.31 + i * 0.17));
      model.object.visible = false;
      model.whenReady.then(() => model.play('walk', 0)).catch(() => {});
      this.deck.add(model.object);
      this.conductors.push({ model, lx: WAYPOINTS[i].lx, lz: WAYPOINTS[i].lz, wp: (i + 1) % WAYPOINTS.length, speed: 1.6 + i * 0.22, chase: false });
    }
  }

  private spawnPassenger() {
    if (this.passenger) return;
    const model = new CharacterModel(MODELS.woman);
    model.applyLook(randomLook('casual', true, () => 0.47));
    model.object.visible = false;
    model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
    this.deck.add(model.object);
    this.passenger = model;
  }

  private buildLocalFerry() {
    if (this.localMesh) return;
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex));
    };
    box(0, 0.4, 0, 6.4, 0.8, 19, 0x1a7a8a);          // hull
    box(0, 1.15, 0, 6.0, 0.35, 18.4, 0x8a8f94);      // deck slab
    box(0, 1.7, -7.5, 5.2, 1.5, 2.4, 0xf2f4f6);      // wheelhouse
    box(0, 2.55, -7.5, 5.6, 0.25, 2.8, 0xffd23f);
    box(0, 1.75, 6.5, 5.2, 1.5, 2.4, 0xf2f4f6);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.name = 'ferry-fare-local-ferry'; mesh.castShadow = false;
    this.localMesh = new THREE.Group(); this.localMesh.name = 'ferry-fare-local';
    this.localMesh.add(mesh); this.localMesh.visible = false;
    this.group.add(this.localMesh);
  }

  // ------------------------------------------------------------- run flow
  private startRun() {
    const list = this.ferries();
    let idx = -1, bestD = Infinity;
    for (let i = 0; i < list.length; i++) if (list[i].state === 'dwell') {
      const d = Math.hypot(list[i].x - QUAY.x, list[i].z - QUAY.z);
      if (d < bestD) { bestD = d; idx = i; }
    }
    let f: FerryLike;
    if (idx >= 0) {
      const ff = this.game.feature<{ riding?: unknown; rideDeparted?: boolean }>('FerryFleet') ?? (this.game as any).ferries;
      if (ff?.riding) { ff.riding = null; ff.rideDeparted = false; }
      this.ferryIdx = idx; f = list[idx];
    } else {
      // No docked FerryFleet boat (streamed out / none dwell): local shuttle instead.
      this.buildLocalFerry();
      this.localFerry = { x: LOCAL.x, z: LOCAL.z0, yaw: 0, state: 'sail', seg: 0, dir: 1 };
      this.ferryIdx = -2; f = this.localFerry;
      if (this.localMesh) this.localMesh.visible = true;
      this.game.hud.toast('LOCAL FERRY', 'No fleet boat at the berth - the local shuttle sails');
    }
    this.spawnConductors(); this.spawnPassenger();
    this.prevSeg = f.seg; this.prevFx = f.x; this.prevFz = f.z;
    this.safe = 0; this.timeLeft = RUN_TIME; this.catchT = 0; this.hidden = false; this.running = true;
    this.mood = 0.8; this.minMood = 1; this.rockAmp = 0.3; this.rockPhase = 0; this.rough = 0;
    this.calmCd = 0; this.moodBucket = 2; this.barkCd = 0; this.prevLocal = { lx: 0, lz: 3 }; this.playerSpeed = 0;
    const w = this.toWorld(f, 0, 3);
    this.game.player.teleport(new THREE.Vector3(w.x, this.waterY(f.x, f.z) + 1.6, w.z));
    this.game.player.facing = f.yaw;
    this.game.player.frozen = false;
    for (const c of this.conductors) { c.wp = (c.wp + 1) % WAYPOINTS.length; c.chase = false; c.model.object.visible = true; }
    if (this.passenger) this.passenger.object.visible = true;
    this.deck.visible = true; this.ring.setVisible(true); this.moodOrb.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'ferry-fare', text: 'Ride free - outrun the conductor' });
    this.game.bus.emit('toast', { big: 'ALL ABOARD - FREE', small: `Hide in the cabins. 4 crossings pays ${PAY.job} dollars - keep the passenger happy for double` });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
  }

  private endRun(paid: boolean, msg: string) {
    if (!this.running) return;
    const smooth = paid && this.minMood >= TIP_MOOD;
    const wasLocal = this.ferryIdx === -2;
    this.running = false; this.ferryIdx = -1;
    this.deck.visible = false; this.ring.setVisible(false); this.moodOrb.setVisible(false);
    if (wasLocal && this.localMesh) this.localMesh.visible = false;
    if (this.passenger) this.passenger.object.visible = false;
    for (const c of this.conductors) { c.model.object.visible = false; if (c.model.ready) c.model.play('idle', 0.1); }
    this.setHud('');
    if (paid) {
      if (smooth) {
        this.game.bus.emit('cash', { amount: PAY.job * 2, reason: 'ferry fare smooth-crossing tip' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'ferry-fare' });
        this.game.bus.emit('toast', { big: 'SMOOTH CROSSING - DOUBLE TIP', small: `+${PAY.job * 2} dollars - the passenger loved the gentle ride` });
      } else {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'ferry fare run' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'ferry-fare' });
        this.game.bus.emit('toast', { big: '4 SAFE CROSSINGS', small: `+${PAY.job} dollars - rough ride, so no double tip` });
      }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ferry-fare' });
      this.game.bus.emit('toast', { big: 'RUN OVER', small: msg });
    }
    const spot = this.scanLand(this.game.player.position.x, this.game.player.position.z);
    this.game.player.teleport(new THREE.Vector3(spot.x, this.ground(spot.x, spot.z), spot.z));
  }

  private caught() {
    this.game.bus.emit('cash', { amount: -PAY.job, reason: 'ferry fare fine' });
    try { this.game.wanted.addHeat(100); } catch { /* wanted not ready */ }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
    this.endRun(false, `Caught on deck - ${PAY.job} dollar fine and a wanted star`);
  }

  // ------------------------------------------------------------- update
  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camQuay = Math.hypot(cam.x - QUAY.x, cam.z - QUAY.z);
    const camPier = Math.hypot(cam.x - PIER.x, cam.z - PIER.z);
    this.visible = this.running || camQuay < FAR || camPier < FAR;
    this.group.visible = this.visible;
    if (!this.running && !this.visible) return;
    if (!this.running) {
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - QUAY.x, p.z - QUAY.z) < 7) {
        this.game.frameBlips.push(this.blip);
        (this.game as any).interact?.offer({
          id: 'ferry-fare-quay', x: QUAY.x, y: 1, z: QUAY.z, r: 7, priority: 4,
          label: `Ride free - fare run (${PAY.job} dollars for 4 crossings)`,
          act: () => this.startRun(),
        });
      }
      return;
    }
    const f = this.ferry();
    if (!f) { this.endRun(false, 'Ferry data lost - run over'); return; }
    // Carry the player with the boat so deck walking stays relative.
    const dx = f.x - this.prevFx, dz = f.z - this.prevFz;
    this.prevFx = f.x; this.prevFz = f.z;
    const p = this.game.player.position;
    if (!this.game.player.vehicle) { p.x += dx; p.z += dz; }
    const local = this.toLocal(f, p.x, p.z);
    if (Math.hypot(local.lx, local.lz) > 14) {
      const w = this.toWorld(f, 0, 3);
      this.game.player.teleport(new THREE.Vector3(w.x, this.waterY(f.x, f.z) + 1.6, w.z));
      this.game.bus.emit('toast', { big: 'BACK ABOARD', small: 'You drifted off the deck' });
    }
    if (this.ferryIdx === -2 && this.localFerry) {
      const lf = this.localFerry;
      lf.z += lf.dir * 2 * dt;
      if (lf.z > LOCAL.z1) { lf.z = LOCAL.z1; lf.dir = -1; lf.seg++; }
      else if (lf.z < LOCAL.z0) { lf.z = LOCAL.z0; lf.dir = 1; lf.seg++; }
      f.x = lf.x; f.z = lf.z;
      if (!this.game.player.vehicle) p.z += lf.dir * 2 * dt; // carry above used the pre-move position
    }
    // Deck rocking: one 10 s cycle, harder at sea (and in rain) than at the berth.
    this.rockPhase += (dt * Math.PI * 2) / ROCK_PERIOD;
    let targetAmp = f.state === 'sail' ? 1 : 0.3;
    if ((this.game as any).weather?.raining) targetAmp = Math.min(1.3, targetAmp * 1.35);
    this.rockAmp += (targetAmp - this.rockAmp) * Math.min(1, dt * 0.5);
    const rockX = Math.sin(this.rockPhase) * 0.055 * this.rockAmp;
    const rockZ = Math.cos(this.rockPhase) * 0.07 * this.rockAmp;
    this.deck.position.set(f.x, this.waterY(f.x, f.z) + 1.55 + Math.sin(this.rockPhase) * 0.1 * this.rockAmp, f.z);
    this.deck.rotation.set(rockX, f.yaw, rockZ);
    if (this.localMesh) {
      this.localMesh.position.set(f.x, this.waterY(f.x, f.z) + 0.9 + Math.sin(this.rockPhase) * 0.1 * this.rockAmp, f.z);
      this.localMesh.rotation.set(rockX, f.yaw, rockZ);
    }
    this.rough = Math.min(1, this.rockAmp * (0.35 + 0.65 * Math.abs(Math.sin(this.rockPhase))));
    this.prevRockX = rockX;
    // Player deck speed (local space): sprinting around rattles the passenger.
    this.playerSpeed = dt > 0 ? Math.hypot(local.lx - this.prevLocal.lx, local.lz - this.prevLocal.lz) / dt : 0;
    this.prevLocal.lx = local.lx; this.prevLocal.lz = local.lz;
    // Hide state + ring on the nearest cabin.
    let nearest: { lx: number; lz: number } | null = null, nd = Infinity;
    for (const c of CABINS) { const d = (local.lx - c.lx) ** 2 + (local.lz - c.lz) ** 2; if (d < nd) { nd = d; nearest = c; } }
    this.hidden = nd < HIDE_R * HIDE_R;
    if (nearest) {
      const w = this.toWorld(f, nearest.lx, nearest.lz);
      this.ring.set(w.x, this.waterY(f.x, f.z) + 1.7, w.z, 5.2 + Math.sin(this.game.time * 4) * 0.4);
      this.ring.setColor(this.hidden ? 0x3cdc5a : 0xffd23f);
    }
    this.updateConductors(dt, f, local);
    if (this.running) this.stepPassenger(dt, f, local);
    // Crossing = ferry reaches a new route segment while you are aboard.
    if (f.seg !== this.prevSeg) {
      this.prevSeg = f.seg; this.catchT = 0;
      this.safe++;
      const smoothLeg = this.mood >= 0.6;
      this.game.bus.emit('toast', { big: `SAFE CROSSING ${this.safe} / ${GOAL}`, small: this.safe >= GOAL ? 'Payout coming' : smoothLeg ? 'Smooth leg - passenger is smiling' : 'Rough leg - the passenger is queasy. Steady them!' });
      if (this.safe >= GOAL) { this.endRun(true, ''); return; }
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRun(false, 'Ran out of time before 4 crossings'); return; }
    const warn = !this.hidden && this.conductors.some((c) => Math.hypot(c.lx - local.lx, c.lz - local.lz) < 5);
    const moodWord = this.mood >= 0.75 ? 'DELIGHTED' : this.mood >= 0.55 ? 'HAPPY' : this.mood >= 0.35 ? 'NERVOUS' : 'MISERABLE';
    this.setHud(`FARE RUN  safe ${this.safe}/${GOAL}  ${Math.ceil(this.timeLeft)}s  MOOD ${Math.round(this.mood * 100)}% ${moodWord}${this.minMood < TIP_MOOD ? '  (double tip lost)' : ''}${this.hidden ? '  HIDDEN' : warn ? '  CONDUCTOR NEAR' : ''}`);
  }

  private stepPassenger(dt: number, f: FerryLike, local: { lx: number; lz: number }) {
    const chased = this.conductors.some((c) => c.chase);
    const nearPassenger = Math.hypot(local.lx - PASSENGER.lx, local.lz - PASSENGER.lz) < 3.5;
    this.calmCd = Math.max(0, this.calmCd - dt); this.barkCd = Math.max(0, this.barkCd - dt);
    // Mood: rocking and jostling drain it, calm hiding recovers it, chases scare it.
    const drain = this.rough * 0.055 * (this.playerSpeed > 2 ? 1.5 : this.playerSpeed > 0.8 ? 1.2 : 1) + (chased ? 0.03 : 0);
    this.mood = Math.max(0, Math.min(1, this.mood - drain * dt + ((this.rough < 0.35 && !chased) ? (this.hidden ? 0.025 : 0.015) * dt : 0)));
    if (this.mood < this.minMood) this.minMood = this.mood;
    const bucket = this.mood >= 0.6 ? 2 : this.mood >= 0.35 ? 1 : 0;
    if (bucket !== this.moodBucket) {
      this.moodBucket = bucket;
      this.moodOrb.setColor(bucket === 2 ? 0x3cdc5a : bucket === 1 ? 0xffd23f : 0xff4444);
      if (this.barkCd <= 0) {
        this.barkCd = 8;
        if (bucket === 1) this.game.bus.emit('toast', { big: 'PASSENGER: "Whoa - steady on!"', small: 'Rocking is souring their mood' });
        else if (bucket === 0) this.game.bus.emit('toast', { big: 'PASSENGER: "I feel sick..."', small: 'Calm them or hide to stop the rough ride hurting' });
        else if (this.mood >= 0.65) this.game.bus.emit('toast', { big: 'PASSENGER: "Smooth sailing, thanks!"', small: 'Keep the mood up for the double tip' });
      }
    }
    if (nearPassenger && this.calmCd <= 0 && !this.game.player.vehicle && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'ferry-fare-calm', x: f.x, y: 1, z: f.z, r: 4, priority: 5,
        label: 'Calm the passenger (steady their mood)',
        act: () => {
          if (!this.running || this.calmCd > 0) return;
          this.calmCd = 6; this.mood = Math.min(1, this.mood + 0.28);
          this.game.bus.emit('toast', { big: 'PASSENGER STEADIED', small: `Mood up to ${Math.round(this.mood * 100)}% - smooth-ride tip is back in play` });
          try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 }); } catch { /* no audio */ }
        },
      });
    }
    const pm = this.passenger;
    if (pm) {
      pm.object.position.set(PASSENGER.lx, 0, PASSENGER.lz);
      pm.object.rotation.set(Math.cos(this.rockPhase) * 0.06 * this.rockAmp, Math.atan2(local.lx - PASSENGER.lx, local.lz - PASSENGER.lz), -Math.sin(this.rockPhase) * 0.09 * this.rockAmp);
      if (Math.hypot(this.game.gfx.camera.position.x - f.x, this.game.gfx.camera.position.z - f.z) < 200) pm.update(dt);
      const w = this.toWorld(f, PASSENGER.lx, PASSENGER.lz);
      this.moodOrb.set(w.x, this.waterY(f.x, f.z) + 3.2, w.z, 0.28);
    }
  }

  private updateConductors(dt: number, f: FerryLike, player: { lx: number; lz: number }) {
    const cam = this.game.gfx.camera.position;
    const nearCam = Math.hypot(cam.x - f.x, cam.z - f.z) < 200;
    for (const c of this.conductors) {
      let tx = WAYPOINTS[c.wp].lx, tz = WAYPOINTS[c.wp].lz, speed = c.speed;
      const dp = Math.hypot(player.lx - c.lx, player.lz - c.lz);
      c.chase = !this.hidden && dp < 5;
      if (c.chase) { tx = player.lx; tz = player.lz; speed = 2.7; }
      const ddx = tx - c.lx, ddz = tz - c.lz, dist = Math.hypot(ddx, ddz);
      if (dist > 0.4) {
        const step = Math.min(dist, speed * dt);
        c.lx += (ddx / dist) * step; c.lz += (ddz / dist) * step;
        c.model.object.rotation.y = Math.atan2(ddx, ddz);
      } else if (!c.chase) { c.wp = (c.wp + 1) % WAYPOINTS.length; }
      c.model.object.position.set(c.lx, 0, c.lz);
      if (nearCam) c.model.update(dt);
    }
    // Caught: cornered in the open, not hidden, a conductor on top of you.
    let cornered = false;
    if (!this.hidden) for (const c of this.conductors) if (Math.hypot(c.lx - player.lx, c.lz - player.lz) < CATCH_R) { cornered = true; break; }
    if (cornered) {
      this.catchT += dt;
      if (this.catchT >= CATCH_TIME) { this.caught(); return; }
    } else this.catchT = Math.max(0, this.catchT - dt * 2);
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    for (const c of this.conductors) this.deck.remove(c.model.object);
    this.conductors.length = 0;
    if (this.passenger) { this.deck.remove(this.passenger.object); this.passenger = null; }
    this.localFerry = null;
    this.ring?.remove(); this.moodOrb?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).ferryFare;
  }
}
