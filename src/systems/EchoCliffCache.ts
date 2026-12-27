// clearing: 24
/**
 * S2505 Echo Cliff Cache - throw, listen, dig where it answers.
 * A thrown stone echoes off the cliff wall after a delay; the delay
 * gives the distance from the stall to the hidden cache. Throw,
 * count the echo, walk to the mound at that distance and dig.
 * Entry PAY.petty, 4 minutes, 4 mounds: each matched dig banks
 * PAY.petty, all 4 pay PAY.job, all 4 with no wrong dig PAY.score.
 * A wrong dig costs PAY.petty. Perf: 4 inst mounds, 1 stone, 1 cliff
 * mesh, skip when camera > 300 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHint } from '../ui/KeyHint';

const CX = 82, CZ = -1242;
const NEAR = 300;
const DURATION = 240;
const OPEN_H = 10, CLOSE_H = 18;
const ECHO_SPEED = 16; // m/s: 9 m -> 0.56 s, 30 m -> 1.9 s, hearable
const STONE_TIME = 0.5;
const THROW_COOL = 1.2;
const DIG_R = 3.2;
const CLIFF_Z = -1210;

const STALL: readonly [number, number] = [82, -1238];
// Cache mounds, all >= 9 m apart, distances from the stall: 9, 15, 23, 30 m.
const CACHES: readonly (readonly [number, number])[] = [
  [82, -1247], [97, -1238], [64, -1252], [104, -1258],
];
const MOUND_UNDUG = 0x9c7a52, MOUND_DUG = 0x3f8f4f, MOUND_WRONG = 0xd83a2a;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _pos = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function rock(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  const g = flat(new THREE.BoxGeometry(w, h, d));
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return tint(g, hex);
}
function distFromStall(x: number, z: number): number {
  return Math.round(Math.hypot(x - STALL[0], z - STALL[1]));
}

export class EchoCliffCache implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private mounds!: InstBatch;
  private stallRing!: InstHandle;
  private echoRing!: InstHandle;
  private stone: THREE.Mesh;
  private cliffMesh: THREE.Mesh | null = null;
  private stoneGeo = new THREE.SphereGeometry(0.22, 10, 8);
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private disposed = false;
  private baseY = 45.9;
  private keeper: CharacterModel | null = null;

  private running = false;
  private timeLeft = DURATION;
  private order: number[] = [];
  private found = 0;
  private wrongDigs = 0;
  private dug: boolean[] = [false, false, false, false];
  private wrongUntil: number[] = [0, 0, 0, 0];
  private throwCool = 0;
  private stoneT = -1; // -1 idle, 0..1 flight
  private stoneFrom = new THREE.Vector3();
  private stoneTo = new THREE.Vector3();
  private echoTimer = -1; // seconds until the echo arrives, -1 = none pending
  private echoDist = 0;
  private echoHeard = false;
  private echoPulse = -1; // expanding ring age at the cliff, -1 = off

  constructor(private game: Game) {
    (game as any).echoCliffCache = this;
    this.group.name = 'echo-cliff-cache';
    try { const y = game.city?.heightAt(CX, CZ); if (typeof y === 'number' && Number.isFinite(y)) this.baseY = y; } catch { /* fallback */ }
    game.gfx.scene.add(this.group);
    this.stone = new THREE.Mesh(this.stoneGeo, mats.std({ color: 0x8a8a8a, roughness: 0.6 }));
    this.stone.castShadow = false; this.stone.visible = false;
    this.group.add(this.stone);
    this.build();
    this.mounds = inst.batch('sphere', CACHES.length, {
      owner: this.group, base: new THREE.Matrix4().makeScale(2.4, 0.8, 2.4), color: MOUND_UNDUG,
    });
    for (let i = 0; i < CACHES.length; i++) {
      _m.makeTranslation(CACHES[i][0], this.yAt(CACHES[i][0], CACHES[i][1]) + 0.15, CACHES[i][1]);
      this.mounds.setMatrixAt(i, _m);
    }
    this.stallRing = inst.add('ring', { x: STALL[0], y: this.yAt(STALL[0], STALL[1]) + 0.15, z: STALL[1], scale: 2.4, color: 0xffd23f, owner: this.group });
    this.echoRing = inst.add('ring', { x: CX, y: this.baseY + 0.2, z: CLIFF_Z + 3, scale: 1, color: 0x9feaff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private yAt(x: number, z: number): number {
    try { const y = this.game.city?.heightAt(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return this.baseY;
  }

  private build() {
    // Cliff wall south of the clearing: one merged rock mesh.
    const parts: THREE.BufferGeometry[] = [];
    const heights = [11, 14, 9, 13, 10, 12];
    for (let i = 0; i < heights.length; i++) {
      const x = 52 + i * 12, y = this.yAt(x, CLIFF_Z);
      parts.push(rock(13, heights[i], 5, x, y + heights[i] / 2, CLIFF_Z, i % 2 ? 0x7d6a58 : 0x8a7560, (i % 2 ? -1 : 1) * 0.08));
      parts.push(rock(3.2, 3.2, 3.2, x - 4, y + 0.6, CLIFF_Z + 5, 0x9c8a72, 0.4));
      parts.push(rock(2.6, 2.2, 2.6, x + 5, y + 0.5, CLIFF_Z + 5.5, 0x8a7560, -0.3));
    }
    parts.push(rock(70, 1.2, 8, CX, this.baseY + 0.3, CLIFF_Z + 4, 0xa08a6c));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.cliffMesh = mesh;
      this.group.add(mesh);
    }
    // Dressing: stall, lamp, floodlight, crates, bench.
    props.add(this.group, 'stall', { x: STALL[0], z: STALL[1], rotY: Math.PI, text: 'ECHO DIG', color: 0x2f8f5b });
    props.add(this.group, 'lamp', { x: STALL[0] - 5, z: STALL[1] + 1, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: STALL[0] + 6, z: STALL[1] + 1, rotY: Math.PI, color: 0x9feaff });
    props.add(this.group, 'crates', { x: STALL[0] + 4, z: STALL[1] - 4, rotY: -0.3, color: 0xd8a24a });
    props.add(this.group, 'bench', { x: STALL[0] - 4, z: STALL[1] - 4, rotY: 0.4, color: 0x8a5a3a });
    // Keeper waiting by the stall.
    try {
      this.keeper = new CharacterModel(MODELS.man);
      this.keeper.applyLook(randomLook('worker', false, () => 0.31));
      this.keeper.object.position.set(STALL[0] - 1.6, this.yAt(STALL[0] - 1.6, STALL[1] - 1), STALL[1] - 1);
      this.keeper.object.rotation.y = Math.PI;
      this.keeper.whenReady.then(() => this.keeper?.play('idle', 0)).catch(() => {});
      this.group.add(this.keeper.object);
    } catch { this.keeper = null; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private target(): number {
    return this.order[this.found] ?? -1;
  }

  private start() {
    if (this.running) return;
    if (!this.open()) { this.game.hud.toast('ECHO CLIFF CLOSED', `Opens ${OPEN_H}:00 - ${CLOSE_H}:00`); return; }
    if (!charge(this.game, PAY.petty, 'echo dig entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.order = [0, 1, 2, 3];
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = this.order[i]; this.order[i] = this.order[j]; this.order[j] = t;
    }
    this.dug = [false, false, false, false];
    this.wrongUntil = [0, 0, 0, 0];
    this.found = 0; this.wrongDigs = 0; this.timeLeft = DURATION;
    this.throwCool = 0; this.stoneT = -1; this.echoTimer = -1; this.echoHeard = false; this.echoPulse = -1;
    for (let i = 0; i < CACHES.length; i++) this.mounds.setColorAt(i, _c.setHex(MOUND_UNDUG));
    this.running = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'echo-cliff-cache', text: 'Echo dig: throw, listen, dig the match' });
    this.game.hud.toast('ECHO DIG', `${keyHint('E', true)} to throw - count the echo, then dig`);
    this.setHud('THROW A STONE - LISTEN FOR THE ECHO');
  }

  private stop(ok: boolean) {
    if (!this.running) return;
    this.running = false;
    this.stoneT = -1; this.echoTimer = -1; this.echoPulse = -1;
    this.stone.visible = false;
    this.echoRing.setVisible(false);
    this.setHud('');
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'echo-cliff-cache' });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'echo cliff cache complete' });
      this.game.hud.toast('ALL 4 CACHES FOUND', `+${PAY.job} dollars`);
      if (this.wrongDigs === 0) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'echo cliff flawless' });
        this.game.hud.toast('FLAWLESS BY EAR', `+${PAY.score} dollars`);
      }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'echo-cliff-cache' });
    }
  }

  private throwStone() {
    if (!this.running || this.throwCool > 0 || this.stoneT >= 0) return;
    const p = this.game.player.position;
    this.throwCool = THROW_COOL;
    this.stoneFrom.set(p.x, p.y + 1.4, p.z);
    const tx = Math.max(56, Math.min(108, p.x));
    this.stoneTo.set(tx, this.yAt(tx, CLIFF_Z) + 7, CLIFF_Z);
    this.stoneT = 0;
    this.stone.visible = true;
    this.echoTimer = -1; this.echoHeard = false;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: _pos.set(p.x, p.y + 1, p.z) });
    this.setHud('STONE OUT - LISTEN FOR THE ECHO...');
  }

  private arriveEcho() {
    const t = this.target();
    if (t < 0) return;
    this.echoDist = distFromStall(CACHES[t][0], CACHES[t][1]);
    this.echoHeard = true;
    this.echoPulse = 0;
    this.echoRing.setVisible(true);
    _pos.set(CX, this.baseY + 1, CLIFF_Z + 3);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_000.ogg', { volume: 0.55, position: _pos });
    const band = this.echoDist <= 12 ? 'NEAR' : this.echoDist <= 18 ? 'MID' : this.echoDist <= 26 ? 'FAR' : 'DEEP';
    this.game.hud.toast(`ECHO ${this.echoDist} m - ${band}`, 'Dig the mound that far from the stall');
    this.setHud(`ECHO ${this.echoDist} m FROM THE STALL - DIG THAT MOUND  ${this.found}/4`);
  }

  private dig(i: number) {
    if (!this.running || this.dug[i]) return;
    _pos.set(CACHES[i][0], this.yAt(CACHES[i][0], CACHES[i][1]) + 1, CACHES[i][1]);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_000.ogg', { volume: 0.5, position: _pos });
    if (!this.echoHeard) {
      this.game.hud.toast('TOO SOON', 'Throw a stone and listen first');
      return;
    }
    if (i === this.target()) {
      this.dug[i] = true;
      this.found++;
      this.mounds.setColorAt(i, _c.setHex(MOUND_DUG));
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'echo cache dug' });
      this.echoHeard = false; this.echoTimer = -1;
      this.game.hud.toast(`CACHE ${this.found}/4`, `+${PAY.petty} dollars - throw again`);
      if (this.found >= CACHES.length) { this.stop(true); return; }
      this.setHud('THROW A STONE - LISTEN FOR THE ECHO...');
    } else {
      this.wrongDigs++;
      this.wrongUntil[i] = this.game.time + 1.5;
      this.mounds.setColorAt(i, _c.setHex(MOUND_WRONG));
      const lost = takeUpTo(this.game, PAY.petty, 'wrong echo dig');
      this.game.hud.toast('WRONG MOUND', lost > 0 ? `-${lost} dollars - that was not the echo` : 'That was not the echo');
      this.setHud(`WRONG MOUND - ECHO WAS ${this.echoDist} m  ${this.found}/4`);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    if (this.keeper && dx * dx + dz * dz < 120 * 120) this.keeper.update(d);

    const p = this.game.player?.position;
    if (!p || this.game.dead) { if (!this.running) this.setHud(''); return; }

    // Entry offer at the stall, on foot only.
    if (!this.running && this.open() && !this.game.player.vehicle) {
      const sx = p.x - STALL[0], sz = p.z - STALL[1];
      if (sx * sx + sz * sz < 36) {
        (this.game as any).interact?.offer({
          id: 'echo-cliff-start', x: STALL[0], y: this.yAt(STALL[0], STALL[1]) + 1, z: STALL[1], r: 6, priority: 3,
          label: `Echo dig - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
      }
    }
    if (!this.running) { this.setHud(''); return; }
    this.game.frameBlips.push(this.blip);
    this.throwCool = Math.max(0, this.throwCool - d);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false); return; }
    if (this.game.player.vehicle) {
      this.setHud(`ECHO DIG - ON FOOT ONLY  ${this.found}/4`);
    } else {
      // Hold E to throw, from anywhere in the clearing.
      const cx = p.x - CX, cz = p.z - CZ;
      if (cx * cx + cz * cz < 90 * 90) {
        (this.game as any).interact?.offer({
          id: 'echo-cliff-throw', x: p.x, y: p.y + 1, z: p.z, r: 6, priority: 5, hold: 0.4,
          label: 'Throw a stone - listen for the echo', act: () => this.throwStone(),
        });
      }
      // Dig offers at every undug mound.
      for (let i = 0; i < CACHES.length; i++) {
        if (this.dug[i]) continue;
        const mx = p.x - CACHES[i][0], mz = p.z - CACHES[i][1];
        if (mx * mx + mz * mz < DIG_R * DIG_R) {
          (this.game as any).interact?.offer({
            id: `echo-cliff-dig-${i}`, x: CACHES[i][0], y: this.yAt(CACHES[i][0], CACHES[i][1]) + 1, z: CACHES[i][1],
            r: DIG_R, priority: 6, label: `Dig mound ${i + 1}`, act: () => this.dig(i),
          });
        }
      }
      if (!this.echoHeard && this.echoTimer < 0 && this.stoneT < 0) {
        const mm = Math.floor(this.timeLeft / 60), ss = Math.floor(this.timeLeft % 60);
        this.setHud(`ECHO DIG ${mm}:${String(ss).padStart(2, '0')} - THROW, LISTEN, DIG  ${this.found}/4`);
      }
    }

    // Stone flight: arc to the cliff, thunk, then the echo delay runs.
    if (this.stoneT >= 0) {
      this.stoneT += d / STONE_TIME;
      if (this.stoneT >= 1) {
        this.stoneT = -1;
        this.stone.visible = false;
        const t = this.target();
        if (t >= 0) {
          this.echoTimer = Math.hypot(CACHES[t][0] - STALL[0], CACHES[t][1] - STALL[1]) / ECHO_SPEED;
          (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_000.ogg', { volume: 0.4, position: this.stoneTo });
        }
      } else {
        const t = this.stoneT;
        this.stone.position.lerpVectors(this.stoneFrom, this.stoneTo, t);
        this.stone.position.y += Math.sin(t * Math.PI) * 3.5;
      }
    }
    if (this.echoTimer >= 0) {
      this.echoTimer -= d;
      if (this.echoTimer < 0) { this.echoTimer = -1; this.arriveEcho(); }
    }
    if (this.echoPulse >= 0) {
      this.echoPulse += d;
      const s = 2 + this.echoPulse * 14;
      this.echoRing.set(CX, this.baseY + 0.2, CLIFF_Z + 3, s);
      if (this.echoPulse > 1.4) { this.echoPulse = -1; this.echoRing.setVisible(false); }
    }
    for (let i = 0; i < CACHES.length; i++) {
      if (!this.dug[i] && this.wrongUntil[i] > 0 && this.game.time > this.wrongUntil[i]) {
        this.wrongUntil[i] = 0;
        this.mounds.setColorAt(i, _c.setHex(MOUND_UNDUG));
      }
    }
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      found: this.found,
      wrongDigs: this.wrongDigs,
      timeLeft: Math.round(this.timeLeft),
      echoHeard: this.echoHeard,
      echoDist: this.echoDist,
      open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.stoneT = -1; this.echoTimer = -1; this.echoPulse = -1;
    this.game.gfx.scene.remove(this.group);
    this.cliffMesh?.geometry.dispose(); // only our own merged mesh: PropKit geometries are shared
    this.stoneGeo.dispose();
    this.mounds.dispose();
    this.stallRing.remove();
    this.echoRing.remove();
    this.hud?.remove();
    delete (this.game as any).echoCliffCache;
  }
}
