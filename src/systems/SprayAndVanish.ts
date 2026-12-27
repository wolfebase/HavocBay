/**
 * S1779 - Spray and Vanish: paint the wall before the sweep.
 * 19:00-01:00 at the east sidewalk of the x=-328 road (anchor -328,-205).
 * One on-foot offer at the SPRAY stall starts a 4-minute heist over 5 walls.
 * Each wall has a patrol lamp on a 12 s cycle: phase 0-4 s the lamp sweeps
 * the wall (spraying then costs 10 s and +25 heat), phase 4-8 s is the blind
 * beat (spraying pays PAY.job), phase 8-12 s is dim (spraying pays PAY.petty).
 * All 5 walls pays PAY.heist. The lamp sweeps hands-free; sprays are offers.
 * Perf: 1 merged wall backing, 5 face planes, 1 ring batch, 1 orb batch,
 * at most 3 local patrol peds, 1 blip, sweep flags refreshed at 1 Hz.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { Getaway } from './Getaway';

const CX = -328, CZ = -205;
const WALL_X = -314; // 14 m off the road centre
const NEAR = 300, PED_NEAR = 120;
const HEIST_SECS = 240, WORK_SECS = 1.2, SPOT_COST = 10, HEAT = 25;
const CYCLE = 12, SWEEP_END = 4, BLIND_END = 8;
const WALL_Z = [-182, -196, -214, -232, -258];
const PAINT = [0xff3a6a, 0x2fd8ff, 0xffd23f, 0x3cdc5a, 0xb44dff];

interface Wall { x: number; z: number; face: THREE.Mesh; mat: THREE.MeshBasicMaterial; painted: boolean; bucket: number; }
interface Patroller { model: CharacterModel; x: number; z: number; wp: number; }

const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

export class SprayAndVanish implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private walls: Wall[] = [];
  private peds: Patroller[] = [];
  private rings!: InstBatch;
  private orbs!: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private heisting = false;
  private left = 0;
  private idx = 0;
  private painted = 0;
  private sprayCd = 0;
  private acc = 0;
  private sweepFlags: boolean[] = [false, false, false, false, false];
  private blip: Blip = { x: CX, z: CZ, color: '#ff3a6a', size: 10 };
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[-235, -218, 'the coal hatch'], [-175, -274, 'the laundry door'], [-175, -356, 'the ice cellar']], 120, 'spray cans');
    (game as any).sprayAndVanish = this;
    this.group.name = 'spray-and-vanish';
    this.game.gfx.scene.add(this.group);
    this.buildWalls();
    this.buildFaces();
    props.add(this.group, 'stall', { x: WALL_X, z: CZ, rotY: -Math.PI / 2, text: 'SPRAY PAINT', color: 0xff3a6a });
    props.add(this.group, 'neon', { x: WALL_X, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'SPRAY', color: 0xff3a6a });
    props.add(this.group, 'lamp', { x: WALL_X + 1, z: CZ + 15, rotY: Math.PI });
    props.add(this.group, 'crates', { x: WALL_X + 2.5, z: CZ - 11, rotY: 0.35, color: 0x2fd8ff });
    props.add(this.group, 'barrels', { x: WALL_X + 2.5, z: CZ + 11, rotY: -0.3, color: 0xffd23f });
    this.rings = inst.batch('ring', WALL_Z.length, { owner: this.group, base: new THREE.Matrix4().makeScale(3, 3, 3) });
    this.rings.visible = false;
    this.orbs = inst.batch('orb', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.35, 0.35) });
    for (let i = 0; i < 3; i++) {
      const model = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      model.applyLook(randomLook('casual', i % 2 === 1, () => 0.21 + i * 0.13));
      const p: Patroller = { model, x: WALL_X + 1, z: WALL_Z[0] - 6 - i * 22, wp: 0 };
      model.object.position.set(p.x, 0, p.z);
      model.whenReady.then(() => { if (!this.disposed) model.play('walk', 0); }).catch(() => {});
      this.group.add(model.object);
      this.peds.push(p);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ff9ec2;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private buildWalls() {
    const parts: THREE.BufferGeometry[] = [];
    for (const z of WALL_Z) {
      const g = new THREE.BoxGeometry(0.35, 3.2, 6.4);
      g.translate(WALL_X, 1.6, z);
      parts.push(g);
      const foot = new THREE.BoxGeometry(1, 0.18, 6.8);
      foot.translate(WALL_X - 0.4, 0.09, z);
      parts.push(foot);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x4a4450, roughness: 0.9 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildFaces() {
    for (let i = 0; i < WALL_Z.length; i++) {
      const mat = mats.uniqueBasic({ color: 0x2a2a30, toneMapped: false });
      this.myMats.push(mat);
      const geo = new THREE.PlaneGeometry(5.2, 2.4);
      this.myGeos.push(geo);
      const face = new THREE.Mesh(geo, mat);
      face.position.set(WALL_X - 0.2, 1.6, WALL_Z[i]);
      face.rotation.y = -Math.PI / 2;
      face.castShadow = false;
      this.group.add(face);
      this.walls.push({ x: WALL_X, z: WALL_Z[i], face, mat, painted: false, bucket: -1 });
    }
  }

  private inHours() { const h = this.game.gfx.timeOfDay; return h >= 19 || h < 1; }
  busy() { return this.heisting; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private addHeat(h: number) {
    try { this.game.wanted?.addHeat?.(h); } catch { /* heat optional */ }
  }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }
  private audio(path: string, x: number, z: number) {
    (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(x, 1, z) });
  }
  private phase(i: number) {
    const p = (this.game.time - i * 2.4) % CYCLE;
    return p < 0 ? p + CYCLE : p;
  }
  private refreshSweepFlags() {
    for (let i = 0; i < this.walls.length; i++) this.sweepFlags[i] = this.phase(i) < SWEEP_END;
  }

  private startHeist() {
    if (this.heisting || !this.inHours()) return;
    this.heisting = true; this.left = HEIST_SECS; this.idx = 0; this.painted = 0; this.sprayCd = 0;
    this.refreshSweepFlags();
    for (const w of this.walls) { w.painted = false; w.bucket = -1; }
    this.rings.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'spray-and-vanish', text: 'Paint 5 walls on the lamp blind beat, then get away' });
    this.game.hud.toast('SPRAY AND VANISH', '5 walls - paint on the blind beat, dodge the lamp sweep');
    this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg', WALL_X, CZ);
  }

  stop() { this.endHeist(false); }

  private sprayCurrent() {
    if (!this.heisting || this.sprayCd > 0) return;
    const w = this.walls[this.idx];
    if (!w || w.painted) return;
    const ph = this.phase(this.idx);
    if (ph < SWEEP_END) {
      this.sprayCd = 1.5;
      this.left = Math.max(0, this.left - SPOT_COST);
      this.addHeat(HEAT);
      this.game.hud.toast('LAMP CAUGHT YOU!', `Swept wall: -${SPOT_COST} s and +${HEAT} heat`);
      this.audio('/assets/audio/kenney-interface-sounds/click_001.ogg', w.x, w.z);
      return;
    }
    w.painted = true; w.bucket = -1; this.painted++;
    const blind = ph < BLIND_END;
    const amount = blind ? PAY.job : PAY.petty;
    this.pay(amount, `wall ${this.idx + 1} painted${blind ? ' on the blind beat' : ''}`);
    this.game.hud.toast(`WALL ${this.painted}/5 PAINTED`, blind ? `Blind beat: +${PAY.job} dollars` : `Dim beat: +${PAY.petty} dollars`);
    this.audio('/assets/audio/kenney-interface-sounds/confirm_001.ogg', w.x, w.z);
    this.idx++;
    if (this.idx >= this.walls.length) {
      if (!this.getaway.on) {
        this.rings.visible = false;
        this.setHud('');
        this.getaway.start(() => this.endHeist(true), () => this.endHeist(false));
      }
    }
  }

  private endHeist(ok: boolean) {
    if (!this.heisting) return;
    this.getaway.stop();
    this.heisting = false;
    this.rings.visible = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'spray-and-vanish' });
    if (ok) {
      this.pay(PAY.heist, 'spray and vanish complete');
      this.game.hud.toast('HEIST BANKED!', `All 5 walls painted - bonus +${PAY.heist} dollars`);
      this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg', WALL_X, CZ);
    } else {
      this.game.hud.toast('HEIST OVER', this.painted > 0 ? `${this.painted} wall(s) banked - no heist bonus` : 'The walls stay blank');
    }
    this.setHud('');
  }

  private patrol(dt: number) {
    const speed = this.heisting ? 2.6 : 1.6;
    for (let i = 0; i < this.peds.length; i++) {
      const p = this.peds[i];
      const tz = WALL_Z[p.wp % WALL_Z.length];
      const dx = WALL_X + 1 - p.x, dz = tz - p.z;
      const d = Math.hypot(dx, dz);
      if (d < 2) {
        p.wp = (p.wp + 1) % WALL_Z.length;
        continue;
      }
      p.x += (dx / d) * speed * dt;
      p.z += (dz / d) * speed * dt;
      p.model.object.position.set(p.x, 0, p.z);
      p.model.object.rotation.y = Math.atan2(dx, dz);
      p.model.locomote(speed, 0.2);
      p.model.update(dt);
      _v.set(p.x, 2.1, p.z); _s.set(1, 1, 1);
      _m.makeTranslation(_v.x, _v.y, _v.z);
      this.orbs.setMatrixAt(i, _m);
    }
    this.orbs.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    this.group.visible = camDist <= NEAR;
    if (camDist > NEAR) { this.setHud(''); return; }
    const p = this.game.player.position;
    const playerDist = Math.hypot(p.x - WALL_X, p.z - CZ);
    if (camDist <= PED_NEAR) this.patrol(dt);
    else this.orbs.visible = false;
    if (camDist <= PED_NEAR) this.orbs.visible = true;

    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.refreshSweepFlags(); }

    if (!this.heisting) {
      if (playerDist < 10) { this.blip.x = WALL_X; this.blip.z = CZ; this.game.frameBlips.push(this.blip); }
      if (!this.inHours()) { this.setHud(playerDist < 10 ? 'Spray and Vanish - 19:00-01:00 only' : ''); return; }
      this.setHud(playerDist < 10 ? `Spray and Vanish - 5 walls, ${PAY.job} dollars on the blind beat, ${PAY.heist} for all` : '');
      if (!this.game.player.vehicle && !this.game.dead && playerDist < 5) {
        (this.game as any).interact?.offer({
          id: 'spray-and-vanish-start', x: WALL_X, y: 1, z: CZ, r: 5, priority: 3,
          label: `Start the spray heist - finish for ${PAY.heist} dollars`, act: () => this.startHeist(),
        });
      }
      return;
    }

    this.left -= dt;
    if (this.sprayCd > 0) this.sprayCd -= dt;
    if (this.left <= 0 || !this.inHours() || this.game.dead) { this.endHeist(false); return; }
    const cur = this.walls[this.idx];
    if (!cur) {
      if (!this.getaway.on) {
        this.rings.visible = false;
        this.setHud('');
        this.getaway.start(() => this.endHeist(true), () => this.endHeist(false));
      }
      return;
    }

    this.blip.x = cur.x; this.blip.z = cur.z;
    this.game.frameBlips.push(this.blip);
    const sweeping = this.sweepFlags[this.idx];

    for (let i = 0; i < this.walls.length; i++) {
      const w = this.walls[i];
      const ph = this.phase(i);
      const bucket = Math.floor(ph * 4); // 0.25 s buckets: only repaint on change
      if (bucket !== w.bucket) {
        w.bucket = bucket;
        w.mat.color.setHex(w.painted ? PAINT[i] : ph < SWEEP_END ? 0xffd23f : ph < BLIND_END ? 0x2fd8ff : 0x2a2a30);
      }
      const scale = i === this.idx ? 1.35 : 1;
      _v.set(w.x, 0.08, w.z); _s.set(scale, scale, scale);
      _m.makeTranslation(_v.x, _v.y, _v.z); _m.scale(_s);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(w.painted ? 0x3cdc5a : i === this.idx ? (sweeping ? 0xff4433 : 0xffd23f) : 0x6a4a8a));
    }
    this.rings.instanceMatrix.needsUpdate = true;
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;

    this.setHud(`Wall ${this.idx + 1}/5 - ${Math.ceil(this.left)}s left - ${sweeping ? 'LAMP SWEEPING - wait!' : 'BLIND BEAT - paint now!'}`);
    if (!this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - cur.x, p.z - cur.z) < 4.5) {
      (this.game as any).interact?.offer({
        id: 'spray-and-vanish-wall', x: cur.x, y: 1, z: cur.z, r: 4.5, priority: 4, hold: WORK_SECS,
        label: sweeping ? `Spray wall ${this.idx + 1}/5 - LAMP SWEEPING!` : `Spray wall ${this.idx + 1}/5 - blind beat!`,
        act: () => this.sprayCurrent(),
      });
    }
  }

  debug() {
    const pedCount = (this.game as any).pedestrians?.peds?.length ?? 0;
    return {
      active: this.heisting || this.inHours(), visible: this.group.visible,
      heisting: this.heisting, idx: this.idx, painted: this.painted,
      left: this.heisting ? Math.ceil(this.left) : 0,
      sweeping: this.sweepFlags, peds: this.peds.length, cityPeds: pedCount,
      wanted: (this.game as any).wanted?.level ?? 0,
      x: CX, z: CZ, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    if (this.heisting) this.heisting = false;
    this.setHud(''); this.hud?.remove(); this.hud = null;
    this.rings.dispose(); this.orbs.dispose();
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).sprayAndVanish;
  }
}
