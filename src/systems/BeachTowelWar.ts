import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
const _unitScale = new THREE.Vector3(1, 1, 1); // compose() needs its own vector for the scale, never the one that holds the position

// Sunset Shore sand (x=9, z=560, open sand, no lane crossed). Sea toward +z:
// the wash creeps up-beach as it rises, so plant high to stay dry.
const CX = 9, CZ = 560;
const STALL = { x: 9, z: 560 };
const PLAYER_Z = 552; // unplanted towel rest spot
const NEAR = 300;
const LIMIT = 240; // 4 minutes
const GOAL = 3; // towels to win the war
const SLOTS = [544, 550, 556, 562, 568]; // plantable spots, high (dry) to low (wash)
const TIDE_Z0 = 534, TIDE_STEP = 2, TIDE_N = 26; // height table, z 534..584

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); return tint(flat(g), hex);
}

export class BeachTowelWar implements System {
  static anchor = { x: 9, z: 560, r: 140 };
  private group = new THREE.Group();
  private run = new THREE.Group();
  private startRing!: InstHandle;
  private arenaRing!: InstHandle;
  private pullRing!: InstHandle;
  private washRing!: InstHandle;
  private slotRings: InstHandle[] = [];
  private slotColor: number[] = [];
  private towels!: InstBatch;
  private blip: Blip = { x: STALL.x, z: STALL.z, color: '#ff8a3d', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private won = 0;
  private timeLeft = LIMIT;
  private pullIn = 14;
  private playerZ: number | null = null; // planted slot, null = towel on the sand
  private rivalZ = 568; // rival towel slot
  private flying = false; // a towel is being swept seaward: the round is lost
  private flyT = 0;
  private grace = 0; // pause between rounds
  private acc = 0; // 1 Hz tick accumulator
  private towelDirty = true;
  private lastPullShown = -1;
  private stakes = 0; // 0, 1 or 2 on the planted towel; 2 locks it for the round
  private stakePay = 0; // double-pay earned by pulled staked towels this war
  private stakeKey = 99999; // last stakes/playerZ/flying shown by the stake poles
  private stakeA!: InstHandle;
  private stakeB!: InstHandle;
  private peds: CharacterModel[] = []; // 3 rivals (first), then 2 idle beachgoers
  private hasPedestrians = false;
  private seaLevel = -0.6; // sampled once from game.city.waterLevel
  private heights: number[] = []; // ground height at TIDE_Z0 + i*TIDE_STEP
  private washH = 0.15; // wash height above sea level, 0.15..0.48, ~24 s cycle
  private lastFront = -1;
  private geos: THREE.BufferGeometry[] = [];
  private groupShown = true;
  private runShown = false;
  private arenaWritten = false;
  private ringsHidden = true;
  private washShownState = false;
  private pullShownState = false;
  private lastPullZ = NaN;

  constructor(private game: Game) {
    (game as any).beachTowelWar = this;
    this.hasPedestrians = !!(game as any).pedestrians?.peds;
    this.group.name = 'beach-towel-war';
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.run);
    this.run.visible = false;
    this.sampleSea();
    this.build();
    this.makePeds();
    this.startRing = inst.add('ring', { x: STALL.x, y: 0.08, z: STALL.z, scale: 3.4, color: 0xff8a3d, owner: this.run });
    this.arenaRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 8.5, color: 0x35e0ff, owner: this.run });
    this.pullRing = inst.add('ring', { x: CX, y: 0.09, z: PLAYER_Z, scale: 2.2, color: 0xffd23f, owner: this.run });
    this.washRing = inst.add('ring', { x: CX, y: 0.07, z: 584, scale: 9, color: 0x35e0ff, owner: this.run, visible: false });
    for (const z of SLOTS) {
      this.slotRings.push(inst.add('ring', { x: CX, y: 0.07, z, scale: 1.7, color: 0x7be04a, owner: this.run, visible: false }));
      this.slotColor.push(-1);
    }
    // Stake poles: one per stake on the planted towel, at its two corners.
    this.stakeA = inst.add('pole', { x: CX - 0.85, y: 0, z: PLAYER_Z + 0.55, color: 0xffd23f, owner: this.run, visible: false });
    this.stakeB = inst.add('pole', { x: CX + 0.85, y: 0, z: PLAYER_Z - 0.55, color: 0x7be04a, owner: this.run, visible: false });
    // One towel batch: 0 = your towel, 1 = rival towel, 2-3 = resting beach towels.
    this.towels = inst.batch('box', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.9, 0.07, 1.3) });
    this.towels.setColorAt(0, new THREE.Color(0x35e0ff));
    this.towels.setColorAt(1, new THREE.Color(0xff4d5e));
    this.towels.setColorAt(2, new THREE.Color(0xffd23f));
    this.towels.setColorAt(3, new THREE.Color(0x7be04a));
    this.layoutTowels(0, 0, 0);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  // Sea level from the real water table (scan seaward until waterLevel is a number);
  // plus a ground-height table so the wash front can be found without per-frame calls.
  private sampleSea() {
    try {
      for (let z = 590; z <= 900; z += 10) {
        const w = this.game.city.waterLevel(CX, z);
        if (typeof w === 'number' && Number.isFinite(w)) { this.seaLevel = w; break; }
      }
    } catch { /* keep SEA fallback */ }
    for (let i = 0; i < TIDE_N; i++) {
      try { const y = this.game.city.heightAt(CX, TIDE_Z0 + i * TIDE_STEP); this.heights.push(Number.isFinite(y) ? y : 0); }
      catch { this.heights.push(0); }
    }
  }

  private heightAtZ(z: number): number {
    const i = Math.max(0, Math.min(TIDE_N - 1, Math.round((z - TIDE_Z0) / TIDE_STEP)));
    return this.heights[i] ?? 0;
  }
  private wetAt(z: number): boolean { return this.heightAtZ(z) < this.seaLevel + this.washH; }
  private washFront(): number {
    for (let i = 0; i < TIDE_N; i++) if (this.heights[i] < this.seaLevel + this.washH) return TIDE_Z0 + i * TIDE_STEP;
    return 588; // wash has not reached the arena yet
  }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 10 && h < 18;
  }

  private build() {
    // All standing dressing in two merged vertex-colour meshes (one lit, one glow):
    // towels + parasols + lifeguard chair + stall + sign + lamp in `group`,
    // neon + crates + barrels in `run`. Two mats calls total in this file.
    const litMat = mats.std({ vertexColors: true, roughness: 0.85 });
    const glowMat = mats.basic({ vertexColors: true, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false });
    const parts: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    const runParts: THREE.BufferGeometry[] = [];
    const runGlow: THREE.BufferGeometry[] = [];
    const rows: Array<[number, number, number]> = [[4.5, 0xd9705a, 0.3], [13.5, 0x24384e, -0.25]];
    for (const [rx, accent, lean] of rows) {
      for (let i = 0; i < 6; i++) {
        const z = 543 + i * 5, rot = lean + (i % 2 ? 0.12 : -0.1);
        for (let s = 0; s < 5; s++) {
          const w = s === 4 ? 0.3 : 0.32;
          parts.push(part(new THREE.BoxGeometry(w, 0.05, 1.3), rx - 0.64 + s * 0.32 + (s === 4 ? 0.08 : 0), 0.04, z, s % 2 ? 0xf2ece0 : accent, 0, rot, 0));
        }
        parts.push(part(new THREE.BoxGeometry(0.34, 0.06, 1.28), rx + 0.72, 0.05, z - 0.1, accent, 0, rot + 0.22, 0));
      }
    }
    for (const [px, pz, col] of [[3, 541, 0xd9705a], [15, 541, 0x5f9a94], [3, 571, 0x5f9a94], [15, 571, 0xd9705a]] as const) {
      parts.push(part(new THREE.CylinderGeometry(0.05, 0.05, 2.1, 6), px, 1.05, pz, 0x9a7b58));
      parts.push(part(new THREE.ConeGeometry(1.15, 0.45, 8), px, 2.15, pz, col, 0, 0.3, 0));
      parts.push(part(new THREE.ConeGeometry(0.9, 0.4, 8), px, 2.22, pz, 0xf2ece0, 0, 0.3, 0));
    }
    const cx = 9, cz = 553;
    for (const dx of [-0.7, 0.7]) for (const dz of [-0.5, 0.5]) parts.push(part(new THREE.BoxGeometry(0.12, 2.2, 0.12), cx + dx, 1.1, cz + dz, 0x9a7b58));
    for (let i = 0; i < 4; i++) parts.push(part(new THREE.BoxGeometry(1.5, 0.08, 0.1), cx, 0.45 + i * 0.5, cz - 0.55, 0x8a6b48));
    parts.push(part(new THREE.BoxGeometry(1.5, 0.12, 1.1), cx, 2.25, cz, 0xd9705a));
    parts.push(part(new THREE.BoxGeometry(1.5, 0.9, 0.1), cx, 2.75, cz - 0.5, 0xf2ece0));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.7, 0.12), cx - 0.65, 3.0, cz + 0.45, 0x9a7b58));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.7, 0.12), cx + 0.65, 3.0, cz + 0.45, 0x9a7b58));
    // Stall at the war desk: posts, counter, roof and a striped awning front.
    const sx = 9, sz = 560;
    for (const dx of [-1.5, 1.5]) for (const dz of [-1.1, 1.1]) parts.push(part(new THREE.BoxGeometry(0.12, 2.4, 0.12), sx + dx, 1.2, sz + dz, 0x6b4a2e));
    parts.push(part(new THREE.BoxGeometry(3.2, 0.9, 1.2), sx, 0.45, sz, 0x8a5a3a));
    parts.push(part(new THREE.BoxGeometry(3.4, 0.08, 1.4), sx, 0.94, sz, 0xd8c49a));
    parts.push(part(new THREE.BoxGeometry(3.8, 0.08, 2.0), sx, 2.52, sz, 0xff8a3d, 0.12, 0, 0));
    for (let i = 0; i < 7; i++) parts.push(part(new THREE.BoxGeometry(0.5, 0.06, 0.6), sx - 1.5 + i * 0.5, 2.32, sz - 1.15, i % 2 ? 0xf2ece0 : 0xff8a3d));
    // Sign board seaward of the chair: posts, dark board, orange trim, three glow bars.
    const sgz = cz - 2.2;
    for (const dx of [-1.6, 1.6]) parts.push(part(new THREE.BoxGeometry(0.12, 2.4, 0.12), cx + dx, 1.2, sgz, 0x6b4a2e));
    parts.push(part(new THREE.BoxGeometry(3.4, 1.2, 0.12), cx, 2.2, sgz, 0x2a2a30));
    parts.push(part(new THREE.BoxGeometry(3.5, 0.1, 0.14), cx, 2.86, sgz, 0xff8a3d));
    parts.push(part(new THREE.BoxGeometry(3.5, 0.1, 0.14), cx, 1.54, sgz, 0xff8a3d));
    for (let i = 0; i < 3; i++) glow.push(part(new THREE.BoxGeometry(0.9, 0.18, 0.05), cx - 1.05 + i * 1.05, 2.2, sgz - 0.09, 0xff8a3d));
    // Lamp stand: pole, arm and head; the warm head face is glow.
    parts.push(part(new THREE.CylinderGeometry(0.07, 0.09, 4.5, 8), 3, 2.25, 552, 0x2e3136));
    parts.push(part(new THREE.BoxGeometry(0.8, 0.08, 0.08), 3.35, 4.42, 552, 0x2e3136));
    parts.push(part(new THREE.BoxGeometry(0.5, 0.18, 0.25), 3.7, 4.32, 552, 0x2e3136));
    glow.push(part(new THREE.BoxGeometry(0.4, 0.08, 0.18), 3.7, 4.22, 552, 0xffd98a));
    // Run only: neon board, crate stack, barrels.
    runParts.push(part(new THREE.BoxGeometry(3.2, 1.1, 0.12), 9, 4.2, 554.5, 0x222226));
    runGlow.push(part(new THREE.BoxGeometry(2.9, 0.85, 0.05), 9, 4.2, 554.42, 0xff8a3d));
    runGlow.push(part(new THREE.BoxGeometry(2.9, 0.12, 0.06), 9, 4.62, 554.42, 0xffd23f));
    const crateCols = [0x8a5a3a, 0x9a6b48, 0x7a4a2e];
    for (let i = 0; i < 3; i++) {
      const s = 1 - i * 0.12, ox = i * 0.18, oz = i % 2 ? -0.15 : 0.1;
      runParts.push(part(new THREE.BoxGeometry(s, s, s), 3.5 + ox, s * 0.5 + i * 0.94, 555 + oz, crateCols[i], 0, 0.15 * i, 0));
      runParts.push(part(new THREE.BoxGeometry(s + 0.04, 0.08, s + 0.04), 3.5 + ox, s * 0.5 + i * 0.94 + s * 0.5 - 0.04, 555 + oz, 0x5a3a22, 0, 0.15 * i, 0));
    }
    for (const [bx, bz, col] of [[14.2, 562.8, 0xb0552a], [14.9, 563.2, 0x2f7f7a], [14.55, 563.9, 0x8a6b48]] as const) {
      runParts.push(part(new THREE.CylinderGeometry(0.35, 0.35, 0.9, 10), bx, 0.45, bz, col));
      runParts.push(part(new THREE.CylinderGeometry(0.36, 0.36, 0.1, 10), bx, 0.72, bz, 0x3a3d42));
      runParts.push(part(new THREE.CylinderGeometry(0.36, 0.36, 0.1, 10), bx, 0.2, bz, 0x3a3d42));
    }
    const addMesh = (list: THREE.BufferGeometry[], mat: THREE.Material, parent: THREE.Group) => {
      if (!list.length) return;
      const geo = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      if (!geo) return;
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      parent.add(mesh);
    };
    addMesh(parts, litMat, this.group);
    addMesh(glow, glowMat, this.group);
    addMesh(runParts, litMat, this.run);
    addMesh(runGlow, glowMat, this.run);
  }

  private makePeds() {
    for (let i = 0; i < 5; i++) {
      try {
        const rival = i < 3;
        const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
        m.applyLook(randomLook(rival ? 'beach' : 'casual', i % 2 === 1, () => 0.31 + i * 0.11));
        m.object.rotation.y = rival ? Math.PI : 0;
        m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
        if (rival) m.object.position.set(CX - 1.6 + i * 1.6, 0, this.rivalZ);
        else m.object.position.set(5 + i * 3, 0, 557 + (i - 3) * 2);
        this.group.add(m.object);
        this.peds.push(m);
      } catch { /* dressing only */ }
    }
  }

  private layoutTowels(fly: number, flyY: number, spin: number) {
    // fly: 0..1 progress of a swept towel arcing seaward (+z) then dropped.
    const pz = this.playerZ ?? PLAYER_Z;
    _e.set(0, spin, 0); _q.setFromEuler(_e);
    _m.compose(_v.set(CX, 0.08 + flyY, pz + fly * 15), _q, _unitScale);
    this.towels.setMatrixAt(0, _m);
    _e.set(0, Math.PI, 0); _q.setFromEuler(_e);
    _m.compose(_v.set(CX, 0.08, this.rivalZ), _q, _unitScale);
    this.towels.setMatrixAt(1, _m);
    _e.set(0, 0.4, 0); _q.setFromEuler(_e);
    _m.compose(_v.set(3, 0.08, 563), _q, _unitScale);
    this.towels.setMatrixAt(2, _m);
    _e.set(0, -0.3, 0); _q.setFromEuler(_e);
    _m.compose(_v.set(15, 0.08, 557), _q, _unitScale);
    this.towels.setMatrixAt(3, _m);
    this.towelDirty = false;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private playSound(file: string, volume: number) {
    try {
      (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume, position: new THREE.Vector3(CX, 1, CZ) });
    } catch { /* audio optional */ }
  }

  start() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    this.active = true; this.won = 0; this.timeLeft = LIMIT; this.acc = 0; this.grace = 0;
    this.stakes = 0; this.stakePay = 0; this.stakeKey = 99999;
    this.rivalZ = 568; this.playerZ = null;
    this.beginRound();
    this.game.bus.emit('mission', { kind: 'start', id: 'beach-towel-war', text: 'Towel war: plant above the wash, win 3 towels in 4 minutes' });
    this.game.hud.toast('TOWEL WAR', 'Plant above the wash - low spots get swept. Win 3 towels.');
    this.playSound('bong_001.ogg', 0.55);
  }

  private beginRound() {
    this.playerZ = null; this.flying = false; this.flyT = 0; this.grace = 0; this.stakes = 0; this.stakeKey = 99999;
    this.pullIn = Math.max(9, 13 + Math.random() * 4 - this.won * 0.7);
    this.towelDirty = true;
    this.lastFront = -1;
  }

  private plantAt(z: number) {
    if (!this.active || this.flying || this.grace > 0 || this.playerZ === z) return;
    this.playerZ = z; this.stakes = 0; this.stakeKey = 99999; // re-planting pulls the stakes out: stake first
    this.towelDirty = true;
    this.playSound('confirmation_001.ogg', 0.6);
    if (z > this.rivalZ) {
      // Seaward of the rival: they are cut off by the wash and must move up first.
      this.rivalZ = Math.max(SLOTS[0], this.rivalZ - 6);
      this.pullIn = Math.max(this.pullIn, 9);
      this.moveRivalPeds();
      this.game.hud.toast('BEHIND THE RIVAL', 'Cut off by the wash - they move up first!');
    } else if (z < this.rivalZ) {
      // Up-beach of the rival: dry, but they dig in and the pull comes fast.
      this.pullIn = Math.min(this.pullIn, 7);
      this.game.hud.toast('UP-BEACH PLANT', 'Dry ground - but the pull comes fast.');
    } else {
      this.game.hud.toast('CONTESTED SPOT', 'Head to head with the rival.');
    }
    if (this.wetAt(z)) this.game.hud.toast('IN THE WASH', 'The wash is already here - it will sweep!');
  }

  // Stake First: one stake and the towel cannot be dragged; a second locks it for the round.
  private stake() {
    if (!this.active || this.flying || this.grace > 0 || this.playerZ === null || this.stakes >= 2) return;
    this.stakes++;
    this.stakeKey = 99999;
    this.playSound('drop_002.ogg', 0.6);
    if (this.stakes === 1) this.game.hud.toast('STAKED', 'A staked towel cannot be dragged - second stake locks it.');
    else this.game.hud.toast('LOCKED FOR THE ROUND', 'No pull and no wash can move it - pulled staked towels pay double.');
  }

  private moveRivalPeds() {
    for (let i = 0; i < 3; i++) { try { this.peds[i].object.position.z = this.rivalZ; } catch { /* ped gone */ } }
  }

  private sweep() {
    if (!this.active || this.flying) return;
    this.flying = true; this.flyT = 0;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast(this.playerZ === null ? 'TOWEL UNPLANTED' : 'TOWEL SWEPT', '-10 s - the wash took it. Re-plant up the beach.');
    this.playSound('back_001.ogg', 0.55);
    if (this.timeLeft <= 0) this.finish(false);
  }

  // 1 Hz: clock, tide sweep, rival drift, and the pull itself.
  private tick() {
    if (!this.active) return;
    if (this.grace > 0) { this.grace -= 1; if (this.grace <= 0) this.beginRound(); return; }
    this.timeLeft = Math.max(0, this.timeLeft - 1);
    if (this.timeLeft <= 0) { this.finish(false); return; }
    if (this.flying) return;
    // Tide: a planted towel caught by the wash is gone before the pull, unless double-staked.
    if (this.playerZ !== null && this.stakes < 2 && this.wetAt(this.playerZ)) { this.sweep(); return; }
    // Rival slides down-beach into the wash when left alone.
    if (this.rivalZ < SLOTS[SLOTS.length - 1] && Math.random() < 0.25) {
      this.rivalZ += 6; this.towelDirty = true; this.moveRivalPeds();
      this.game.hud.toast('RIVAL SLIDES DOWN', 'They ride the wash - get behind them.');
      this.playSound('error_001.ogg', 0.45);
    }
    // Slot colours: green dry, yellow marginal, red in the wash.
    for (let i = 0; i < SLOTS.length; i++) {
      const diff = this.heightAtZ(SLOTS[i]) - this.seaLevel;
      const c = diff < this.washH ? 2 : diff < this.washH + 0.12 ? 1 : 0;
      if (c !== this.slotColor[i]) {
        this.slotColor[i] = c;
        this.slotRings[i].setColor(c === 2 ? 0xff4d5e : c === 1 ? 0xffd23f : 0x7be04a);
      }
    }
    this.pullIn -= 1;
    if (this.pullIn > 0) return;
    this.resolvePull();
  }

  private resolvePull() {
    // A planted, dry towel holds; a staked towel cannot be dragged even if the wash is on it.
    if (this.playerZ !== null && (!this.wetAt(this.playerZ) || this.stakes >= 2)) {
      this.won++;
      if (this.stakes >= 1) this.stakePay += this.stakes >= 2 ? PAY.job * 2 : PAY.job; // pulled staked towel pays double
      this.playSound('confirmation_002.ogg', 0.65);
      if (this.won >= GOAL) { this.finish(true); return; }
      this.game.hud.toast(this.stakes >= 1 ? `STAKED PULL HELD ${this.won}/${GOAL}` : `TIDE LINE HELD ${this.won}/${GOAL}`,
        this.stakes >= 2 ? 'Locked - the pull bounced off. Next towel!' : this.stakes >= 1 ? 'Staked - the pull could not drag it. Next towel!' : 'Above the wash - next towel!');
      this.grace = 2;
    } else {
      this.sweep();
      if (this.active && !this.flying) this.grace = 2;
    }
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.flying = false; this.grace = 0;
    this.washRing.setVisible(false);
    for (const r of this.slotRings) r.setVisible(false);
    this.pullRing.setVisible(false);
    if (ok) {
      const payout = PAY.gig + this.stakePay;
      this.game.bus.emit('cash', { amount: payout, reason: 'towel war - tide line held' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'beach-towel-war', text: `Towel war won - tide line held 3 towels for ${payout} dollars` });
      this.game.hud.toast('TOWEL WAR WON', `+${payout} dollars - you held the tide line`);
      try { this.game.wanted?.addHeat?.(6); } catch { /* heat optional */ }
      this.playSound('confirmation_002.ogg', 0.65);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'beach-towel-war', text: `Towel war lost at ${this.won}/${GOAL} towels` });
      this.game.hud.toast('TOWEL WAR LOST', `${this.won}/${GOAL} towels held - plant above the wash`);
      this.playSound('back_001.ogg', 0.5);
    }
    this.setHud('');
    this.stakePay = 0; this.stakes = 0; this.stakeKey = 99999;
    this.ringsHidden = true; this.washShownState = false; this.pullShownState = false; this.lastPullZ = NaN;
  }

  private setGroupVisible(v: boolean) { if (this.groupShown !== v) { this.groupShown = v; this.group.visible = v; } }
  private setRunVisible(v: boolean) { if (this.runShown !== v) { this.runShown = v; this.run.visible = v; } }

  stop(ok = false) { if (this.active) this.finish(ok); }
  busy(): boolean { return this.active; }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camDist2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    if (camDist2 > NEAR * NEAR) { this.setGroupVisible(false); this.setRunVisible(false); this.setHud(''); return; }
    this.setGroupVisible(true);
    this.setRunVisible(this.active);
    const p = this.game.player.position;
    const open = this.openHours();
    const nearStall = (p.x - STALL.x) ** 2 + (p.z - STALL.z) ** 2 < 49;
    this.startRing.set(STALL.x, 0.08, STALL.z, 3.4 + Math.sin(this.game.time * 3) * 0.25);
    if (!this.arenaWritten) { this.arenaWritten = true; this.arenaRing.set(CX, 0.06, CZ, 8.5); }

    if (!this.active) {
      if (!this.ringsHidden) {
        this.pullRing.setVisible(false); this.washRing.setVisible(false);
        for (const r of this.slotRings) r.setVisible(false);
        this.ringsHidden = true; this.washShownState = false; this.pullShownState = false;
      }
      this.blip.x = STALL.x; this.blip.z = STALL.z; this.blip.color = open ? '#ff8a3d' : '#888888'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && open && !this.game.player.vehicle && nearStall) {
        (this.game as any).interact?.offer({
          id: 'beach-towel-war-start', x: STALL.x, y: 1, z: STALL.z, r: 7, priority: 4,
          label: `Towel war - win 3 towels for ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 1600) {
        this.setHud(open ? 'TOWEL WAR 10:00-18:00 - plant above the wash, win 3 towels'
          : `TOWEL WAR opens 10:00-18:00 (now ${Math.floor(this.game.gfx.timeOfDay)}:00) - the neon stays on`);
      } else this.setHud('');
      if (camDist2 < 120 * 120) for (const m of this.peds) { try { m.update(dt); } catch { /* anim optional */ } }
      return;
    }

    // Tide: wash height rises and falls on a ~24 s cycle (game.time, never the clock).
    this.washH = 0.15 + 0.33 * (1 - Math.cos(this.game.time * 0.26));
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick(); if (!this.active) return; }
    if (this.game.dead || this.game.player.vehicle) { this.finish(false); return; }

    // Wash front ring + slot rings follow the live tide.
    const front = this.washFront();
    if (Math.abs(front - this.lastFront) > 0.2) {
      this.lastFront = front;
      this.washRing.set(CX, 0.07, front, 9);
    }
    if (!this.washShownState) { this.washShownState = true; this.washRing.setVisible(true); }
    if (this.ringsHidden) { this.ringsHidden = false; for (let i = 0; i < SLOTS.length; i++) this.slotRings[i].setVisible(true); }

    if (this.flying) {
      this.flyT += dt;
      const t = Math.min(1, this.flyT / 1.2);
      this.layoutTowels(t, Math.sin(t * Math.PI) * 1.4, t * 2.2);
      if (t >= 1) this.beginRound();
    } else if (this.towelDirty) {
      this.layoutTowels(0, 0, 0);
    }

    // Rivals lean in as the pull lands.
    const lean = this.pullIn <= 4 && !this.flying && this.grace <= 0;
    if (lean !== (this.lastPullShown === 1)) {
      this.lastPullShown = lean ? 1 : 0;
      for (let i = 0; i < 3; i++) { try { this.peds[i].object.rotation.x = lean ? 0.25 : 0; } catch { /* ped gone */ } }
    }
    const pz = this.playerZ ?? PLAYER_Z;
    if (this.pullIn <= 4 || pz !== this.lastPullZ) { this.lastPullZ = pz; this.pullRing.set(CX, 0.09, pz, 2.2 + (this.pullIn <= 4 ? Math.sin(this.game.time * 8) * 0.3 : 0)); }
    const pullVis = this.grace <= 0 && !this.flying;
    if (pullVis !== this.pullShownState) { this.pullShownState = pullVis; this.pullRing.setVisible(pullVis); }
    // Stake poles follow the planted towel; refresh only when stakes, spot or flight change.
    const key = this.stakes * 1000 + (this.playerZ ?? -1) + (this.flying ? 10000 : 0);
    if (key !== this.stakeKey) {
      this.stakeKey = key;
      const showA = this.stakes >= 1 && this.playerZ !== null && !this.flying;
      const showB = this.stakes >= 2 && this.playerZ !== null && !this.flying;
      if (showA) this.stakeA.setTRS(CX - 0.85, 0, this.playerZ! + 0.55, 0.05, 0.55, 0.05);
      this.stakeA.setVisible(showA);
      if (showB) this.stakeB.setTRS(CX + 0.85, 0, this.playerZ! - 0.55, 0.05, 0.55, 0.05);
      this.stakeB.setVisible(showB);
      this.pullRing.setColor(this.stakes >= 2 ? 0x7be04a : this.stakes >= 1 ? 0xff8a3d : 0xffd23f);
    }
    if (camDist2 < 120 * 120) for (const m of this.peds) { try { m.update(dt); } catch { /* anim optional */ } }
    this.blip.x = CX; this.blip.z = this.playerZ ?? PLAYER_Z; this.blip.color = '#ff8a3d'; this.blip.size = 11;
    this.game.frameBlips.push(this.blip);

    // Stake the planted towel (tap on phones): one stake stops a drag, a second locks it for the round.
    if (!this.game.dead && !this.game.player.vehicle && this.grace <= 0 && !this.flying && this.playerZ !== null && this.stakes < 2
      && (p.x - CX) ** 2 + (p.z - this.playerZ) ** 2 < 12.25) {
      (this.game as any).interact?.offer({
        id: 'beach-towel-war-stake', x: CX, y: 1, z: this.playerZ, r: 3.5, priority: 8,
        label: this.stakes === 0 ? 'STAKE TOWEL - CANNOT BE DRAGGED' : 'SECOND STAKE - LOCK IT FOR THE ROUND',
        act: () => this.stake(),
      });
    }
    // Plant / re-plant at whichever slot the player stands by.
    if (!this.game.dead && !this.game.player.vehicle && this.grace <= 0 && !this.flying) {
      for (let i = 0; i < SLOTS.length; i++) {
        if (this.playerZ === SLOTS[i]) continue;
        if ((p.x - CX) ** 2 + (p.z - SLOTS[i]) ** 2 < 12.25) {
          (this.game as any).interact?.offer({
            id: `beach-towel-war-plant-${i}`, x: CX, y: 1, z: SLOTS[i], r: 3.5, priority: 7,
            label: this.playerZ === null ? (this.wetAt(SLOTS[i]) ? `PLANT HERE - IN THE WASH` : 'PLANT TOWEL HERE')
              : (this.wetAt(SLOTS[i]) ? 'RE-PLANT HERE - IN THE WASH' : 'RE-PLANT TOWEL HERE'),
            act: () => this.plantAt(SLOTS[i]),
          });
          break;
        }
      }
    }
    const slotIdx = this.playerZ === null ? -1 : SLOTS.indexOf(this.playerZ);
    this.setHud(`TOWEL WAR ${this.won}/${GOAL} - ${slotIdx < 0 ? 'PICK A SPOT' : `SPOT ${slotIdx + 1}/5${this.stakes ? ` STAKES ${this.stakes}/2` : ''}`} - PULL ${Math.max(0, Math.ceil(this.pullIn))}s - ${Math.max(0, Math.ceil(this.timeLeft))}s${this.washH > 0.38 ? ' - WASH IN' : ''}`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, won: this.won,
      pullIn: Math.round(this.pullIn), timeLeft: Math.round(this.timeLeft),
      playerZ: this.playerZ, rivalZ: this.rivalZ, slots: SLOTS,
      stakes: this.stakes, locked: this.stakes >= 2, stakePay: this.stakePay,
      washH: +this.washH.toFixed(2), seaLevel: this.seaLevel, washFront: this.washFront(),
      playerWet: this.playerZ !== null && this.wetAt(this.playerZ),
      flying: this.flying, open: this.openHours(),
      localPeds: this.peds.length, hasPedestrians: this.hasPedestrians,
      cityPeds: (this.game as any).pedestrians?.peds?.length ?? 0, hasHud: !!this.game.hud, x: CX, z: CZ,
    };
  }

  dispose() {
    this.disposed = true; this.active = false;
    try { this.startRing?.remove(); this.arenaRing?.remove(); this.pullRing?.remove(); this.washRing?.remove(); this.stakeA?.remove(); this.stakeB?.remove(); } catch { /* already gone */ }
    for (const r of this.slotRings) { try { r.remove(); } catch { /* already gone */ } }
    this.slotRings.length = 0;
    try { this.towels?.dispose(); } catch { /* already gone */ }
    for (const g of this.geos) g.dispose(); this.geos.length = 0;
    this.game.gfx.scene.remove(this.run);
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).beachTowelWar;
  }
}
