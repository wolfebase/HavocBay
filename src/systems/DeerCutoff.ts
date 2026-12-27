// clearing: 24
/**
 * Deer Cutoff - cut the herd off before it tires.
 * A deer ped flees from the player, breathing harder and slowing as the
 * chase goes on. Chase it flat out and it runs straight through the fence;
 * cut across its escape line and wait for the breath, then stand in the
 * four cutoff rings near the deer to seal them. All 4 rings pays PAY.job,
 * all 4 while the deer is tired (breath under 35%) pays PAY.score.
 * Flat forest meadow at (-220, -1690), ground y 46.3, open 08:00-18:00,
 * 4 minutes per run, PAY.petty entry. Escape through the fence costs PAY.petty.
 * No-run visitor sees only meadow, fence, a wandering deer and one wooden
 * hunting stand with a sign; the four cutoff rings appear only during a run.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { dress, type Herd } from '../render/AnimalKit';

const CX = -220, CZ = -1690, NEAR = 300;
const RUN_TIME = 240;
const FIELD_R = 32;          // deer is lost past this radius (fence at 34)
const RING_R = 16;           // cutoff rings sit on a 16 m square of escape lines
const TIRED_AT = 0.35;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _col = new THREE.Color();

function part(geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}
function merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  return mesh;
}
function wrap(a: number): number { return Math.atan2(Math.sin(a), Math.cos(a)); }

export class DeerCutoff implements System {
  private realHerd: Herd | null = null; // real animals, see docs/COOKBOOK.md R24
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private deer: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private gy = 46.3;
  private active = false;
  private timeLeft = RUN_TIME;
  private dx = 6; private dz = -4;      // deer position, local to the group
  private dir = 0;                        // deer heading, atan2(x, z)
  private breath = 1;                    // 1 fresh, 0 spent
  private sealed: boolean[] = [false, false, false, false];
  private sealedCount = 0;
  private jukeT = 0;
  private wanderT = 0;
  private blip: Blip = { x: CX, z: CZ, color: '#7ec850', size: 8 };
  private static ringPos: readonly [number, number][] = [[RING_R, 0], [0, RING_R], [-RING_R, 0], [0, -RING_R]];

  constructor(private game: Game) {
    (game as any).deerCutoff = this;
    this.group.name = 'deer-cutoff';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.group.position.set(CX, this.gy, CZ);
    game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.8, 1.8, 1.8) });
    this.paintRings();
    this.rings.visible = false; // run only: rings appear when a run starts
    this.makeDeer();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#c8f79a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'deer', name: 'DEER', glyph: 'D', bg: '#3f7a2e',
      rows: () => [
        { t: 'Deer Cutoff', s: this.active ? `${this.sealedCount}/4 rings - breath ${Math.round(this.breath * 100)}%` : this.open() ? `Open 08:00-18:00 - entry ${PAY.petty} dollars` : 'Closed - opens 08:00', c: '#c8f79a' },
        { t: 'Cut it off', s: `${PAY.petty} dollars entry`, act: () => this.tryStart(true) },
      ],
    });
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 18; }
  busy(): boolean { return this.active; }

  private build() {
    // Fence: 16 posts and two rails each way round, at 34 m.
    const fence: THREE.BufferGeometry[] = [];
    const N = 16;
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2;
      const x = Math.sin(a) * 34, z = Math.cos(a) * 34;
      fence.push(part(new THREE.BoxGeometry(0.22, 1.15, 0.22), x, 0.58, z));
      const a2 = ((i + 1) / N) * Math.PI * 2;
      const mx = (x + Math.sin(a2) * 34) / 2, mz = (z + Math.cos(a2) * 34) / 2;
      const len = Math.hypot(Math.sin(a2) * 34 - x, Math.cos(a2) * 34 - z);
      fence.push(part(new THREE.BoxGeometry(len, 0.12, 0.08), mx, 1.0, mz, 0, a + Math.PI / N, 0));
      fence.push(part(new THREE.BoxGeometry(len, 0.12, 0.08), mx, 0.55, mz, 0, a + Math.PI / N, 0));
    }
    const fenceMesh = merged(fence, mats.std({ color: 0x7a5c38, roughness: 0.9 }));
    if (fenceMesh) this.group.add(fenceMesh);
    // Grass tufts inside the field: one merged mesh, darker foot under each clump.
    const tufts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 40; i++) {
      const a = (i * 2.399963) % (Math.PI * 2), r = 4 + ((i * 7.13) % 1) * 28;
      const x = Math.sin(a) * r, z = Math.cos(a) * r;
      tufts.push(part(new THREE.ConeGeometry(0.35, 0.7, 5), x, 0.35, z));
    }
    const tuftMesh = merged(tufts, mats.std({ color: 0x6f9448, roughness: 1 }));
    if (tuftMesh) tuftMesh.castShadow = false;
    if (tuftMesh) this.group.add(tuftMesh);
    // One wooden hunting stand in the wood: raised platform, rail, bench and a
    // pitched roof on four posts, built from weathered wood tones.
    const stand: THREE.BufferGeometry[] = [];
    for (const sx of [-1.15, 1.15]) for (const sz of [-1.15, 1.15])
      stand.push(part(new THREE.BoxGeometry(0.22, 2.3, 0.22), -10 + sx, 1.15, -9 + sz));
    stand.push(part(new THREE.BoxGeometry(2.7, 0.18, 2.7), -10, 2.4, -9));
    stand.push(part(new THREE.BoxGeometry(2.7, 0.12, 0.12), -10, 3.1, -9 - 1.25));
    stand.push(part(new THREE.BoxGeometry(2.7, 0.12, 0.12), -10, 3.1, -9 + 1.25));
    stand.push(part(new THREE.BoxGeometry(0.12, 0.12, 2.7), -10 - 1.25, 3.1, -9));
    stand.push(part(new THREE.BoxGeometry(0.12, 0.12, 2.7), -10 + 1.25, 3.1, -9));
    stand.push(part(new THREE.BoxGeometry(2.2, 0.12, 0.6), -10, 2.62, -9 + 0.6)); // bench seat
    stand.push(part(new THREE.BoxGeometry(2.2, 0.45, 0.1), -10, 2.95, -9 + 0.9)); // bench back
    stand.push(part(new THREE.BoxGeometry(3.1, 0.12, 1.7), -10, 3.75, -9, 0, 0, 0.38)); // roof front slope
    stand.push(part(new THREE.BoxGeometry(3.1, 0.12, 1.7), -10, 3.75, -9, 0, 0, -0.38)); // roof back slope
    stand.push(part(new THREE.BoxGeometry(0.16, 0.9, 0.16), -10 - 1.4, 3.4, -9 - 1.3));
    stand.push(part(new THREE.BoxGeometry(0.16, 0.9, 0.16), -10 + 1.4, 3.4, -9 - 1.3));
    stand.push(part(new THREE.BoxGeometry(0.16, 0.9, 0.16), -10 - 1.4, 3.4, -9 + 1.3));
    stand.push(part(new THREE.BoxGeometry(0.16, 0.9, 0.16), -10 + 1.4, 3.4, -9 + 1.3));
    const standMesh = merged(stand, mats.look('wood'));
    if (standMesh) this.group.add(standMesh);
    props.add(this.group, 'sign', { x: -14, z: -13, rotY: 0.6, text: 'DEER CUTOFF', color: 0x6b4a2e });
  }

  private makeDeer() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('casual', false, () => 0.35));
    m.object.position.set(this.dx, 0, this.dz);
    m.object.rotation.y = this.dir;
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.deer = m;
    this.realHerd = dress([m.object], 'stag', { trial: true, owner: this.group, fixed: true });
    this.group.add(m.object);
  }

  private paintRings() {
    for (let i = 0; i < 4; i++) {
      _m.compose(_p.set(DeerCutoff.ringPos[i][0], 0.12, DeerCutoff.ringPos[i][1]), _q.identity(), _s.set(1, 1, 1));
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _col.setHex(this.sealed[i] ? 0x3cdc5a : 0xffb02e));
    }
  }

  start() { this.tryStart(false); }
  private tryStart(chargeIt: boolean) {
    if (this.active || this.disposed) return;
    if (chargeIt) {
      if (!this.open()) { this.game.hud.toast('DEER CUTOFF CLOSED', 'Opens 08:00 - the field rests until then'); return; }
      if (!charge(this.game, PAY.petty, 'deer cutoff')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    }
    this.active = true; this.timeLeft = RUN_TIME;
    this.dx = 6; this.dz = -4; this.dir = Math.PI; this.breath = 1;
    this.sealed = [false, false, false, false]; this.sealedCount = 0;
    this.paintRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'deer-cutoff', text: 'Cut the deer off - seal all 4 rings' });
    this.game.hud.toast('DEER ON THE MOVE!', 'Cut across its line - do not chase it to the fence');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _p.set(CX, this.gy + 2, CZ) }); } catch { /* audio optional */ }
  }
  stop() {
    if (!this.active) return;
    this.active = false; this.setHud('');
  }
  private finish(won: boolean, escaped: boolean) {
    if (!this.active) return;
    this.active = false;
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'deer cutoff' });
      this.game.hud.toast('DEER RINGED!', `+${PAY.job} dollars - all 4 rings sealed`);
      if (this.breath < TIRED_AT) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'deer cutoff, tired deer' });
        this.game.hud.toast('TIRED DEER!', `+${PAY.score} dollars bonus - you waited for the breath`);
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'deer-cutoff' });
    } else if (escaped) {
      const lost = takeUpTo(this.game, PAY.petty, 'deer escaped the field');
      this.game.hud.toast('DEER ESCAPED!', lost > 0 ? `-${lost} dollars - it slipped the fence` : 'It slipped the fence');
      this.game.bus.emit('mission', { kind: 'fail', id: 'deer-cutoff' });
    } else {
      this.game.hud.toast('TIME UP', 'The deer slips away into the trees');
      this.game.bus.emit('mission', { kind: 'fail', id: 'deer-cutoff' });
    }
    this.setHud('');
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  /** Move the deer: flee the player, lean outwards while fresh, wobble and slow when spent. */
  private stepDeer(d: number) {
    const p = this.game.player.position;
    const wx = CX + this.dx, wz = CZ + this.dz;
    const pdx = wx - p.x, pdz = wz - p.z;
    const dist = Math.hypot(pdx, pdz);
    const chased = this.active && !this.game.player.vehicle && !this.game.dead && dist < 20;
    this.breath = Math.max(0, Math.min(1, this.breath + (chased ? -0.055 : 0.09) * d));
    this.jukeT -= d;
    let speed = 0;
    if (chased) {
      let want = Math.atan2(pdx, pdz);
      const ox = this.dx, oz = this.dz;
      if (ox * ox + oz * oz > 24 * 24) want += wrap(Math.atan2(-ox, -oz) - want) * 0.35; // steer back inside
      if (dist < 5 && this.jukeT <= 0) { this.jukeT = 2.2; this.dir += Math.random() < 0.5 ? 1.3 : -1.3; } // sidestep
      this.dir += wrap(want - this.dir) * Math.min(1, d * 3);
      speed = 2.6 + this.breath * 5.4;           // fresh ~8 m/s, spent ~2.6 m/s
    } else if (!this.active) {
      this.wanderT -= d;
      if (this.wanderT <= 0) { this.wanderT = 3 + Math.random() * 4; this.dir += (Math.random() - 0.5) * 1.6; }
      if (this.dx * this.dx + this.dz * this.dz > 20 * 20) this.dir = Math.atan2(-this.dx, -this.dz);
      speed = 1.1;
    }
    if (this.breath < TIRED_AT && chased) speed *= 0.75; // heavy breathing: it gives ground
    this.dx += Math.sin(this.dir) * speed * d;
    this.dz += Math.cos(this.dir) * speed * d;
    if (this.deer) {
      this.deer.object.position.set(this.dx, 0, this.dz);
      this.deer.object.rotation.y = this.dir;
      this.deer.locomote(speed);
      this.deer.update(d);
    }
  }

  private stepRings() {
    if (!this.active) return;
    const p = this.game.player.position;
    for (let i = 0; i < 4; i++) {
      if (this.sealed[i]) continue;
      const rx = CX + DeerCutoff.ringPos[i][0], rz = CZ + DeerCutoff.ringPos[i][1];
      const nearRing = (p.x - rx) ** 2 + (p.z - rz) ** 2 < 4.5;              // player standing in the ring
      const deerNear = (this.dx - DeerCutoff.ringPos[i][0]) ** 2 + (this.dz - DeerCutoff.ringPos[i][1]) ** 2 < 169; // deer within 13 m
      if (nearRing && deerNear && !this.game.player.vehicle) {
        this.sealed[i] = true; this.sealedCount++;
        this.paintRings();
        this.game.hud.toast(`RING SEALED ${this.sealedCount}/4`, this.breath < TIRED_AT ? 'The deer is spent - keep the pressure on' : 'Cut it off from this side');
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: _p.set(rx, this.gy + 1, rz) }); } catch { /* audio optional */ }
        if (this.sealedCount >= 4) this.finish(true, false);
      }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.rings.visible = this.active;
    this.stepDeer(d);
    this.stepRings();
    if (this.active) {
      this.timeLeft -= d;
      if (this.dx * this.dx + this.dz * this.dz > FIELD_R * FIELD_R) this.finish(false, true);
      else if (this.timeLeft <= 0) this.finish(false, false);
    }
    if (!this.game.dead && !this.game.player.vehicle) {
      const p = this.game.player.position;
      if (!this.active && this.open() && (p.x - (CX - 14)) ** 2 + (p.z - (CZ - 13)) ** 2 < 42) {
        (this.game as any).interact?.offer({
          id: 'deer-cutoff-start', x: CX - 14, y: this.gy + 1, z: CZ - 13, r: 6.5, priority: 3,
          label: `Cut off the deer - ${PAY.petty} dollars entry`,
          act: () => this.tryStart(true),
        });
      }
    }
    if (this.open() || this.active) this.game.frameBlips.push(this.blip);
    if (this.active) {
      const secs = Math.max(0, Math.ceil(this.timeLeft));
      const clock = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
      const breath = this.breath < TIRED_AT ? 'TIRED - now!' : `${Math.round(this.breath * 100)}% breath`;
      this.setHud(`DEER ${this.sealedCount}/4 rings - ${breath} - ${clock} left`);
    } else this.setHud('');
  }

  debug() {
    return { active: this.active, visible: this.group.visible, sealed: this.sealedCount, breath: +this.breath.toFixed(3), timeLeft: Math.max(0, Math.round(this.timeLeft)), open: this.open(), deer: { x: +this.dx.toFixed(1), z: +this.dz.toFixed(1) }, x: CX, z: CZ };
  }

  dispose() {
    this.disposed = true;
    this.realHerd?.dispose();
    this.active = false;
    this.rings?.dispose();
    if (this.deer) this.group.remove(this.deer.object);
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    delete (this.game as any).deerCutoff;
  }
}
