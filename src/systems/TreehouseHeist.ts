import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';

const CX = 2520, CZ = 200, NEAR = 300, DECK_H = 14, RUN_TIME = 300, VIEW = 14, HALF = 0.55;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _eye = new THREE.Vector3(), _you = new THREE.Vector3(), _p = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

interface Guard { model: CharacterModel; x: number; z: number; yaw: number; wp: number; pause: number; alert: number; seeT: number; sees: boolean; cone: THREE.Mesh; coneMat: THREE.MeshBasicMaterial; patrol: number; }
interface Crate { x: number; z: number; taken: boolean }

export class TreehouseHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private canopy = new THREE.Group();
  private gy = 66.2;
  private guards: Guard[] = [];
  private crates: Crate[] = [];
  private crateBatch!: InstBatch;
  private climber!: InstHandle;
  private branchRing!: InstHandle;
  private baseRing!: InstHandle;
  private shake = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private height = 0;
  private branch = 0;
  private shiftCd = 0;
  private seen = 0;
  private unseen = true;
  private heistPaid = false;
  private scorePaid = false;
  private grabbed = 0;
  private carrying = 0;
  private touchClimb = 0;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb02e', size: 9 };

  constructor(private game: Game) {
    (game as any).treehouseHeist = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep 66.2 */ }
    this.group.name = 'treehouse-heist';
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 2; }
  busy(): boolean { return this.running; }

  private build() {
    const gy = this.gy;
    const wood: THREE.BufferGeometry[] = [];
    const leafA: THREE.BufferGeometry[] = [];
    const leafB: THREE.BufferGeometry[] = [];
    const add = (arr: THREE.BufferGeometry[], g: THREE.BufferGeometry) => { arr.push(g); };
    const box = (arr: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); if (ry) g.rotateY(ry); g.translate(x, y, z); arr.push(g);
    };
    const cyl = (arr: THREE.BufferGeometry[], r1: number, r2: number, h: number, x: number, y: number, z: number, rx = 0, rz = 0) => {
      const g = new THREE.CylinderGeometry(r1, r2, h, 8).toNonIndexed(); if (rx) g.rotateX(rx); if (rz) g.rotateZ(rz); g.translate(x, y, z); arr.push(g);
    };
    // Trunk and 6 climb branches (angles 0..5, radius 2.2 from trunk).
    cyl(wood, 0.55, 0.85, DECK_H + 3, CX, gy + (DECK_H + 3) / 2, CZ);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const bx = CX + Math.cos(a) * 2.4, bz = CZ + Math.sin(a) * 2.4;
      const g = new THREE.CylinderGeometry(0.14, 0.22, 3.4, 7).toNonIndexed();
      g.rotateZ(Math.PI / 2.4 * Math.cos(a) * -1); g.rotateX(Math.PI / 2.4 * Math.sin(a));
      g.translate(bx, gy + 2.4 + i * 2.1, bz); wood.push(g);
      void bx; void bz;
    }
    // Stilts, deck, railings, roof, rope ladder on the south face.
    for (const [sx, sz] of [[-2.2, -2.2], [2.2, -2.2], [-2.2, 2.2], [2.2, 2.2]] as const) {
      cyl(wood, 0.16, 0.2, DECK_H, CX + sx, gy + DECK_H / 2, CZ + sz);
    }
    box(wood, 5.4, 0.35, 5.4, CX, gy + DECK_H, CZ);
    for (const s of [-1, 1]) {
      box(wood, 5.4, 0.12, 0.12, CX, gy + DECK_H + 1.05, CZ + s * 2.65);
      box(wood, 0.12, 0.12, 5.4, CX + s * 2.65, gy + DECK_H + 1.05, CZ);
      for (let i = -1; i <= 1; i++) {
        box(wood, 0.1, 1.05, 0.1, CX + i * 1.6, gy + DECK_H + 0.5, CZ + s * 2.65);
        box(wood, 0.1, 1.05, 0.1, CX + s * 2.65, gy + DECK_H + 0.5, CZ + i * 1.6);
      }
    }
    box(wood, 5.8, 0.2, 5.8, CX, gy + DECK_H + 2.6, CZ, 0.3);
    const roof = new THREE.ConeGeometry(4.6, 2.2, 4).toNonIndexed(); roof.rotateY(Math.PI / 4); roof.translate(CX, gy + DECK_H + 3.7, CZ); wood.push(roof);
    cyl(wood, 0.05, 0.05, DECK_H, CX - 0.35, gy + DECK_H / 2, CZ + 2.95);
    cyl(wood, 0.05, 0.05, DECK_H, CX + 0.35, gy + DECK_H / 2, CZ + 2.95);
    for (let i = 0; i < 7; i++) box(wood, 0.7, 0.08, 0.08, CX, gy + 1 + i * 2, CZ + 2.95);
    // Canopy (separate group so a branch shift visibly shakes the tree).
    for (let i = 0; i < 9; i++) {
      const a = i * 2.39996, r = i % 3 === 0 ? 1.2 : 2.8;
      const s = new THREE.SphereGeometry(2.2 - (i % 3) * 0.35, 9, 7).toNonIndexed();
      s.scale(1, 0.72, 1); s.translate(CX + Math.cos(a) * r, gy + DECK_H + 2.4 + (i % 3) * 0.9, CZ + Math.sin(a) * r);
      (i % 2 ? leafB : leafA).push(s);
    }
    const woodGeo = mergeGeometries(wood, false); wood.forEach((g) => g.dispose());
    if (woodGeo) { const m = new THREE.Mesh(woodGeo, mats.look('wood')); m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    const leafGeoA = mergeGeometries(leafA, false); leafA.forEach((g) => g.dispose());
    if (leafGeoA) { const m = new THREE.Mesh(leafGeoA, mats.std({ color: 0x2e7a34, roughness: 0.9 })); this.canopy.add(m); }
    const leafGeoB = mergeGeometries(leafB, false); leafB.forEach((g) => g.dispose());
    if (leafGeoB) { const m = new THREE.Mesh(leafGeoB, mats.std({ color: 0x4a9a3f, roughness: 0.9 })); this.canopy.add(m); }
    // Geometry was built in world coords; shift children local so canopy sway pivots at the trunk base.
    for (const ch of this.canopy.children) { ch.position.set(-CX, -gy, -CZ); ch.updateMatrix(); }
    this.canopy.position.set(CX, gy, CZ);
    this.group.add(this.canopy);
    // Ground dressing (PropKit, off the driving lanes).
    props.add(this.group, 'stall', { x: CX - 11, y: gy, z: CZ + 8, rotY: 0.5, text: 'TREEHOUSE\nHEIST', color: 0xffb02e });
    props.add(this.group, 'crates', { x: CX + 10, y: gy, z: CZ - 9, rotY: 0.4 });
    props.add(this.group, 'lamp', { x: CX - 8, y: gy, z: CZ + 6 });
    props.add(this.group, 'floodlight', { x: CX + 9, y: gy, z: CZ + 7, rotY: -0.7, color: 0xffd23f });
    props.add(this.group, 'bench', { x: CX - 12, y: gy, z: CZ - 6, rotY: 0.9 });
    // Six loot crates on the deck.
    this.crates = [];
    const spots: Array<[number, number]> = [[-2, -1.8], [0, -1.8], [2, -1.8], [-2, 1.2], [0, 1.2], [2, 1.2]];
    for (const [ox, oz] of spots) this.crates.push({ x: CX + ox, z: CZ + oz, taken: false });
    this.crateBatch = inst.batch('box', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(0.9, 0.9, 0.9) });
    this.refreshCrates();
    this.baseRing = inst.add('ring', { x: CX, y: gy + 0.08, z: CZ, scale: 3.2, color: 0xffb02e, owner: this.group });
    this.branchRing = inst.add('ringThin', { x: CX, y: gy + 0.08, z: CZ, scale: 1.6, color: 0x66ff99, owner: this.group });
    this.climber = inst.add('orb', { x: CX, y: gy + 1, z: CZ, scale: 0.4, color: 0xffd23f, owner: this.group });
    this.climber.setVisible(false);
    // Two owners: one patrols a loop, one scans the ladder.
    this.makeGuard(0, CX - 8, CZ + 6, 10, 0);
    this.makeGuard(1, CX + 3.2, CZ + 4.5, 0, 1);
  }

  private refreshCrates() {
    for (let i = 0; i < this.crates.length; i++) {
      const c = this.crates[i];
      _m.makeTranslation(c.x, this.gy + DECK_H + 0.5, c.z);
      this.crateBatch.setMatrixAt(i, _m);
      this.crateBatch.setColorAt(i, _c.setHex(c.taken ? 0x333333 : 0xffc832));
      this.crateBatch.handles[i]?.setVisible(!c.taken);
    }
  }

  private makeGuard(idx: number, x: number, z: number, patrol: number, scan: number) {
    const model = new CharacterModel(MODELS[idx ? 'woman' : 'man']);
    model.applyLook(randomLook('worker', idx === 1, () => 0.3 + idx * 0.13));
    model.object.position.set(x, this.gy, z);
    model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
    this.group.add(model.object);
    const coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.25, depthWrite: false, side: THREE.DoubleSide });
    const cone = new THREE.Mesh(new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2), coneMat);
    cone.position.set(x, this.gy + 0.08, z); cone.renderOrder = 2;
    this.group.add(cone);
    this.guards.push({ model, x, z, yaw: idx ? Math.PI : 0.6, wp: 0, pause: 0, alert: 0, seeT: 0, sees: false, cone, coneMat, patrol, _scan: scan } as Guard & { _scan: number });
    void idx;
  }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'treehouse heist entry')) {
      this.game.hud.toast('SHORT ON CASH', `${PAY.petty} dollars to climb in`);
      return;
    }
    this.running = true; this.timeLeft = RUN_TIME; this.height = 0; this.branch = 0;
    this.seen = 0; this.unseen = true; this.heistPaid = false; this.scorePaid = false;
    this.grabbed = 0; this.carrying = 0; this.shake = 0;
    for (const c of this.crates) c.taken = false;
    this.refreshCrates();
    this.climber.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'treehouse-heist', text: 'Treehouse Heist' });
    this.game.hud.toast('TREEHOUSE HEIST', 'A/D change branch, hold E to climb quietly');
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.climber.setVisible(false);
    this.setHud('');
  }

  private endRun(ok: boolean, why: string) {
    this.game.hud.toast(ok ? 'HEIST DONE' : 'HEIST FAILED', why);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'treehouse-heist' });
    this.stop();
  }

  private grabCrate() {
    if (!this.running || this.height < DECK_H - 1) return;
    const c = this.crates.find((k) => !k.taken);
    if (!c) return;
    c.taken = true; this.grabbed++;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'treehouse crate' });
    this.game.hud.toast('CRATE BANKED', `+${PAY.gig} dollars - ${this.grabbed} of 6`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _p.set(CX, this.gy + DECK_H, CZ) });
    this.refreshCrates();
    if (this.grabbed >= 4 && !this.heistPaid) {
      this.heistPaid = true;
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'treehouse four crates' });
      this.game.hud.toast('FOUR CRATES', `+${PAY.heist} dollars bonus`);
    }
    if (this.grabbed >= 6) {
      if (this.unseen && !this.scorePaid) {
        this.scorePaid = true;
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'treehouse unseen' });
        this.game.hud.toast('UNSEEN!', `+${PAY.score} dollars - nobody saw you`);
      }
      this.endRun(true, `${this.grabbed} crates up the canopy`);
    }
  }

  private dropCrate() {
    if (!this.running || this.height < DECK_H - 1 || this.grabbed === 0) return;
    const taken = this.crates.filter((k) => k.taken);
    if (!taken.length) return;
    taken[taken.length - 1].taken = false;
    this.grabbed--;
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'treehouse dropped crate' });
    this.game.hud.toast('CRATE DROPPED', `-${PAY.petty} dollars - it tumbled down`);
    this.refreshCrates();
  }

  private shiftBranch(dir: number) {
    if (this.shiftCd > 0) return;
    this.shiftCd = 0.45;
    this.branch = ((this.branch + dir) % 6 + 6) % 6;
    this.shake = 0.7;
    // A loud shift (high, while climbing) rattles the whole tree.
    const loud = this.height > 6 && this.game.input.down('KeyE');
    if (loud) {
      this.game.wanted.addHeat(20);
      this.game.bus.emit('crime', { kind: 'treehouse-shake', heat: 20, position: _p.set(CX, this.gy + this.height, CZ) });
      this.game.hud.toast('BRANCH SHOOK!', '+20 heat - crouch and shift slowly');
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_medium_000.ogg', { volume: 0.45, position: _p.set(CX, this.gy + this.height, CZ) });
    }
  }

  private stepGuard(g: Guard, d: number) {
    if (g.patrol === 0) {
      // Patrol a loop around the base; pause and look at the tree.
      if (g.pause > 0) {
        g.pause -= d;
        g.yaw += Math.sin(this.game.time * 0.9) * d * 0.7;
      } else {
        const target = Math.atan2(CZ - g.z, CX - g.x);
        const wps: Array<[number, number]> = [[CX - 9, CZ + 7], [CX + 9, CZ + 8], [CX + 10, CZ - 8], [CX - 10, CZ - 8]];
        const [tx, tz] = wps[g.wp % wps.length];
        const dx = tx - g.x, dz = tz - g.z, dist = Math.hypot(dx, dz);
        if (dist < 1.2) { g.wp++; g.pause = 2.2; } else {
          const sp = 1.7;
          g.x += (dx / dist) * sp * d; g.z += (dz / dist) * sp * d;
          g.yaw = Math.atan2(dx, dz);
        }
        void target;
      }
    } else {
      // Ladder watcher: scans back and forth.
      g.yaw = Math.sin(this.game.time * 0.55) * 1.1 + Math.PI;
      g.x = CX + 3.2 + Math.sin(this.game.time * 0.3) * 0.8;
      g.z = CZ + 4.5 + Math.cos(this.game.time * 0.22) * 0.6;
    }
    const moving = g.pause <= 0 && g.patrol === 0;
    g.model.object.position.set(g.x, this.gy, g.z);
    g.model.object.rotation.y = g.yaw;
    if (g.model.ready) g.model.locomote(moving ? 1.7 : 0);
    // Sight cone (G4), throttled; climbing low in the tree is also visible.
    g.seeT -= d;
    const px = this.game.player.position.x, pz = this.game.player.position.z;
    const climbing = this.running && this.height < 9;
    const tx = climbing ? CX + Math.cos((this.branch / 6) * Math.PI * 2) * 2.2 : px;
    const tz = climbing ? CZ + Math.sin((this.branch / 6) * Math.PI * 2) * 2.2 : pz;
    const dx = tx - g.x, dz = tz - g.z, dist = Math.hypot(dx, dz);
    if (g.seeT <= 0) {
      g.seeT = 0.2;
      const off = Math.atan2(dx, dz) - g.yaw;
      const inCone = dist < VIEW && Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
      const ty = climbing ? this.gy + this.height : this.game.player.position.y + 0.6;
      g.sees = inCone && los(this.game, _eye.set(g.x, this.gy + 1.6, g.z), _you.set(tx, ty, tz));
    }
    const rate = g.sees ? (this.game.player.crouch ? 0.6 : 1.5) * (1.3 - dist / VIEW) : -0.4;
    g.alert = Math.max(0, Math.min(1, g.alert + rate * d));
    g.coneMat.color.setHex(g.alert > 0.6 ? 0xff4433 : g.alert > 0.05 ? 0xffc833 : 0x66ff99);
    g.cone.position.set(g.x, this.gy + 0.08, g.z);
    g.cone.rotation.y = g.yaw;
    if (g.alert >= 1 && this.running) {
      g.alert = 0;
      this.seen++; this.unseen = false;
      this.game.hud.toast('SPOTTED!', this.seen >= 2 ? 'Twice is too much' : 'The owner saw you - climb higher, stay quiet');
      (this.game as any).audio?.play('/assets/audio/kenney-digital-audio/laser3.ogg', { volume: 0.6, position: _p.set(g.x, this.gy + 1.5, g.z) });
      if (this.seen >= 2) this.endRun(false, 'Spotted twice - the owner kicked you out');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (this.shake > 0) {
      this.shake = Math.max(0, this.shake - d);
      this.canopy.rotation.z = Math.sin(this.game.time * 28) * 0.02 * this.shake;
      this.canopy.rotation.x = Math.cos(this.game.time * 24) * 0.015 * this.shake;
    } else { this.canopy.rotation.z = 0; this.canopy.rotation.x = 0; }
    for (const g of this.guards) this.stepGuard(g, d);
    if (dx * dx + dz * dz < 14400) for (const g of this.guards) g.model.update(d);
    if (!this.running) {
      if (this.open() && !this.game.player.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
          (this.game as any).interact?.offer({
            id: 'treehouse-entry', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 3,
            label: `Climb the treehouse - ${PAY.petty} dollars`, act: () => this.start(),
          });
          this.setHud('TREEHOUSE - climb, grab crates, do not wake the owner');
        } else this.setHud('');
      } else this.setHud('');
      if (this.open()) this.game.frameBlips.push(this.blip);
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'treehouse-heist' });
      this.game.hud.toast('NIGHT OVER', `${this.grabbed} crates banked - the owner locks up`);
      this.stop();
      return;
    }
    this.shiftCd -= d;
    this.touchClimb -= d;
    const side = this.game.input.axis('KeyA', 'KeyD');
    if (side !== 0) this.shiftBranch(side);
    const climbing = this.game.input.down('KeyE') || this.touchClimb > 0;
    if (climbing && this.height < DECK_H) this.height = Math.min(DECK_H, this.height + d * 1.7);
    else if (!climbing && this.height > 0) this.height = Math.max(0, this.height - d * 0.7);
    const a = (this.branch / 6) * Math.PI * 2;
    const cxp = CX + Math.cos(a) * 2.2, czp = CZ + Math.sin(a) * 2.2;
    this.climber.set(cxp, this.gy + this.height + 0.6, czp);
    this.branchRing.set(cxp, this.gy + this.height + 0.06, czp, 1.4);
    this.baseRing.setColor(this.seen > 0 ? 0xff5533 : 0xffb02e);
    if (!this.game.player.vehicle && !this.game.dead) {
      const p = this.game.player.position;
      if (this.height >= DECK_H - 1) {
        (this.game as any).interact?.offer({ id: 'treehouse-grab', x: p.x, y: p.y + 1, z: p.z, r: 10, priority: 5, label: `Grab a crate - ${PAY.gig} dollars`, act: () => this.grabCrate() });
        if (this.grabbed > 0) (this.game as any).interact?.offer({ id: 'treehouse-drop', x: p.x, y: p.y + 1, z: p.z, r: 10, priority: 4, label: 'Drop a crate', act: () => this.dropCrate() });
      } else {
        (this.game as any).interact?.offer({ id: 'treehouse-climb', x: p.x, y: p.y + 1, z: p.z, r: 10, priority: 4, label: 'Hold to climb', act: () => { this.touchClimb = 0.35; } });
      }
    }
    this.setHud(`TREEHOUSE ${Math.floor(this.height)}m - crates ${this.grabbed}/6 - ${Math.ceil(this.timeLeft)}s${this.seen ? ' - SPOTTED x' + this.seen : ''}`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, open: this.open(), height: Math.round(this.height * 10) / 10, branch: this.branch, grabbed: this.grabbed, seen: this.seen, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), guards: this.guards.length, crates: this.crates.filter((c) => !c.taken).length };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    for (const g of this.guards) { g.cone.geometry.dispose(); g.coneMat.dispose(); }
    this.game.gfx.scene.remove(this.group);
    this.crateBatch?.dispose();
    this.baseRing?.remove();
    this.branchRing?.remove();
    this.climber?.remove();
    this.hud?.remove();
    delete (this.game as any).treehouseHeist;
  }
}
