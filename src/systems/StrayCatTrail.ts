/**
 * S1971 Stray Cat Trail - follow the prints before they fade.
 * The fun is fading evidence: the cat drops paw prints behind it and they
 * fade after 12 s, and it veers away the moment you enter its 8 m sight
 * cone - so you follow old prints and cut across instead of chasing it.
 * Reach its nap spot and feed it 3 times in 4 minutes for PAY.gig.
 * Losing the trail for 20 s costs 10 s; a startled cat costs 10 s.
 * Stall + lamp + PAWS neon on the sidewalk 11 m off the x=410 road at
 * (421, 41), hours 09:00-20:00, on foot. 1 cat, 1 print batch (24 max),
 * 6 local peds, 1 blip. Feeding is a tap offer - phone friendly.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { dress, type Herd } from '../render/AnimalKit';

const CX = 410, CZ = 41;
const SX = 421, SZ = 41;
const NEAR = 300;
const RUN_S = 240;
const PRINT_LIFE = 12;
const PRINT_N = 24;
const SIGHT = 8, HALF_CONE = 0.65;
const MIN_X = 418, MAX_X = 438, MIN_Z = 20, MAX_Z = 62;

interface Print { x: number; z: number; age: number; active: boolean }
interface MPed { model: CharacterModel; x: number; z: number; hx: number; hz: number; yaw: number; t: number }

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class StrayCatTrail implements System {
  private realHerd: Herd | null = null; // real animals, see docs/COOKBOOK.md R24
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ring: ReturnType<typeof inst.add> | null = null;
  private prints: Print[] = [];
  private printBatch!: InstBatch;
  private printNext = 0;
  private printAcc = 0;
  private fadeAcc = 0;
  private blip: Blip = { x: SX, z: SZ, color: '#ffb347', size: 9 };
  private peds: MPed[] = [];

  private running = false;
  private feeds = 0;
  private timeLeft = 0;
  private lostT = 0;
  private startleCd = 0;

  private cat = new THREE.Group();
  private tail: THREE.Mesh | null = null;
  private coneMat = mats.uniqueBasic({ color: 0xffd23f, transparent: true, opacity: 0.16, depthWrite: false });
  private cone!: THREE.Mesh;
  private cx = SX; private cz = SZ; private yaw = Math.PI;
  private mode: 'sit' | 'wander' | 'return' | 'nap' | 'flee' = 'sit';
  private tx = SX; private tz = SZ;
  private modeT = 0;
  private napX = SX + 6; private napZ = SZ + 8;
  private bobT = 0;
  private geos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).strayCatTrail = this;
    this.group.name = 'stray-cat-trail';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.build();
    this.buildCat();
    this.makePeds();
    for (let i = 0; i < PRINT_N; i++) this.prints.push({ x: 0, z: 0, age: 0, active: false });
    this.printBatch = inst.batch('disc', PRINT_N, { owner: this.group, base: new THREE.Matrix4().makeScale(0.26, 0.26, 0.26) });
    for (const h of this.printBatch.handles) h.setVisible(false);
    this.ring = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 2.6, color: 0xffb347, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private geo(g: THREE.BufferGeometry): THREE.BufferGeometry { this.geos.push(g); return g; }

  private build() {
    props.add(this.group, 'stall', { x: SX, z: SZ, rotY: -Math.PI / 2, text: 'PAWS', color: 0xffa02e });
    props.add(this.group, 'neon', { x: SX + 1.6, y: 4.2, z: SZ, rotY: -Math.PI / 2, text: 'PAWS', color: 0xffb347 });
    props.add(this.group, 'lamp', { x: SX + 7, z: SZ - 7, color: 0xffe2a0 });
    props.add(this.group, 'crates', { x: SX + 5, z: SZ + 6, rotY: 0.3, color: 0xb07a3a });
    props.add(this.group, 'bench', { x: SX + 8, z: SZ, rotY: -Math.PI / 2, color: 0x7a4a26 });
    props.add(this.group, 'cart', { x: SX + 3, z: SZ + 8.5, rotY: 0.4, color: 0xffa02e });
    props.add(this.group, 'cones', { x: SX - 0.4, z: SZ + 6.5, rotY: 0, color: 0xff5a2a });
  }

  private buildCat() {
    const fur = mats.std({ color: 0xe8823a, roughness: 0.9 });
    const dark = mats.std({ color: 0x9a4f1d, roughness: 0.9 });
    const eye = mats.basic({ color: 0x14100a });
    const body = new THREE.Mesh(this.geo(new THREE.SphereGeometry(0.32, 14, 10)), fur);
    body.scale.set(1, 0.82, 1.5); body.position.y = 0.34;
    const head = new THREE.Mesh(this.geo(new THREE.SphereGeometry(0.21, 12, 10)), fur);
    head.position.set(0, 0.52, 0.5);
    const earG = this.geo(new THREE.ConeGeometry(0.09, 0.18, 6));
    const e1 = new THREE.Mesh(earG, dark); e1.position.set(-0.11, 0.72, 0.48);
    const e2 = new THREE.Mesh(earG, dark); e2.position.set(0.11, 0.72, 0.48);
    const eyeG = this.geo(new THREE.SphereGeometry(0.035, 8, 6));
    const y1 = new THREE.Mesh(eyeG, eye); y1.position.set(-0.09, 0.55, 0.69);
    const y2 = new THREE.Mesh(eyeG, eye); y2.position.set(0.09, 0.55, 0.69);
    const legG = this.geo(new THREE.CylinderGeometry(0.05, 0.045, 0.3, 6));
    const legPos: [number, number, number][] = [[-0.16, 0.15, 0.28], [0.16, 0.15, 0.28], [-0.16, 0.15, -0.28], [0.16, 0.15, -0.28]];
    for (const [x, y, z] of legPos) { const l = new THREE.Mesh(legG, dark); l.position.set(x, y, z); this.cat.add(l); }
    const tail = new THREE.Mesh(this.geo(new THREE.CylinderGeometry(0.035, 0.05, 0.55, 6)), dark);
    tail.position.set(0, 0.5, -0.55); tail.rotation.x = 0.9;
    this.tail = tail;
    this.cat.add(body, head, e1, e2, y1, y2, tail);
    this.cat.position.set(SX, 0, SZ);
    this.group.add(this.cat);
    this.realHerd = dress([this.cat], 'cat', { trial: true, owner: this.group, scale: 1.2 });
    this.cone = new THREE.Mesh(this.geo(new THREE.CircleGeometry(SIGHT, 14, -Math.PI / 2 - HALF_CONE, HALF_CONE * 2).rotateX(-Math.PI / 2)), this.coneMat);
    this.cone.position.set(SX, 0.07, SZ);
    this.cone.castShadow = false;
    this.group.add(this.cone);
  }

  private makePeds() {
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.4;
      const hx = SX + 3 + Math.cos(a) * 5, hz = SZ + Math.sin(a) * 6;
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook(i % 3 === 0 ? 'beach' : 'casual', i % 2 === 1, () => 0.15 + i * 0.11));
      model.object.position.set(hx, 0, hz);
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      this.group.add(model.object);
      this.peds.push({ model, x: hx, z: hz, hx, hz, yaw: a, t: Math.random() * 4 });
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 20; }
  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, feeds: this.feeds, mode: this.mode, open: this.open(), prints: this.prints.filter((p) => p.active).length, cat: { x: this.cx, z: this.cz } };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
  }

  start() {
    if (this.running || !this.open() || this.disposed || this.game.player.vehicle || this.game.dead) return;
    this.running = true; this.feeds = 0; this.timeLeft = RUN_S; this.lostT = 0; this.startleCd = 0;
    this.napX = MIN_X + 4 + Math.random() * (MAX_X - MIN_X - 8);
    this.napZ = MIN_Z + 4 + Math.random() * (MAX_Z - MIN_Z - 8);
    this.cx = SX; this.cz = SZ; this.yaw = Math.PI;
    this.mode = 'wander'; this.pickTarget(); this.modeT = 0;
    for (const p of this.prints) p.active = false;
    for (const h of this.printBatch.handles) h.setVisible(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'stray-cat-trail', text: 'Follow the paw prints - feed the cat 3 times' });
    this.game.hud.toast('FOLLOW THE PRINTS', 'The cat fades its trail - cut across, do not chase');
    this.sound();
  }

  stop(win: boolean) {
    if (!this.running) return;
    this.running = false; this.mode = 'sit';
    this.cx = SX; this.cz = SZ; this.yaw = Math.PI;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'stray cat trail' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'stray-cat-trail' });
      this.game.hud.toast('CAT FED!', `+${PAY.gig} dollars - the cat purrs and dozes off`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'stray-cat-trail' });
      this.game.hud.toast('TRAIL COLD', 'The cat slipped away into the alleys');
    }
    this.setHud('');
    this.sound();
  }

  private pickTarget() {
    this.tx = MIN_X + Math.random() * (MAX_X - MIN_X);
    this.tz = MIN_Z + Math.random() * (MAX_Z - MIN_Z);
  }

  private dropPrint() {
    const slot = this.printNext; this.printNext = (this.printNext + 1) % PRINT_N;
    const p = this.prints[slot];
    p.x = this.cx; p.z = this.cz; p.age = 0; p.active = true;
    _m.makeTranslation(p.x, 0.05, p.z);
    this.printBatch.setMatrixAt(slot, _m);
    this.printBatch.handles[slot].setVisible(true);
    _c.setHex(0xffd23f); this.printBatch.setColorAt(slot, _c);
  }

  private fadePrints() {
    // 1 Hz: age every print, hide the faded ones.
    for (let i = 0; i < PRINT_N; i++) {
      const p = this.prints[i]; if (!p.active) continue;
      p.age++;
      if (p.age >= PRINT_LIFE) { p.active = false; this.printBatch.handles[i].setVisible(false); continue; }
      const k = 1 - p.age / PRINT_LIFE;
      _c.setHex(0xffd23f).multiplyScalar(0.25 + 0.75 * k);
      this.printBatch.setColorAt(i, _c);
    }
  }

  private moveCat(d: number, speed: number) {
    const dx = this.tx - this.cx, dz = this.tz - this.cz;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.6) return;
    const want = Math.atan2(dx, dz);
    const off = Math.atan2(Math.sin(want - this.yaw), Math.cos(want - this.yaw));
    this.yaw += off * Math.min(1, d * 6);
    const step = Math.min(dist, speed * d);
    this.cx += Math.sin(this.yaw) * step;
    this.cz += Math.cos(this.yaw) * step;
    this.printAcc += d;
    if (this.printAcc >= 0.7) { this.printAcc = 0; this.dropPrint(); }
  }

  private stepCat(d: number) {
    this.bobT += d;
    this.startleCd = Math.max(0, this.startleCd - d);
    const p = this.game.player.position;
    if (this.running && this.mode !== 'nap' && this.startleCd <= 0) {
      const dx = p.x - this.cx, dz = p.z - this.cz;
      const dist = Math.hypot(dx, dz);
      if (dist < SIGHT && dist > 0.01) {
        const off = Math.atan2(Math.sin(Math.atan2(dx, dz) - this.yaw), Math.cos(Math.atan2(dx, dz) - this.yaw));
        if (Math.abs(off) < HALF_CONE) {
          this.mode = 'flee'; this.modeT = 2.2; this.startleCd = 4;
          this.tx = this.cx - dx * 2; this.tz = this.cz - dz * 2;
          this.timeLeft = Math.max(0, this.timeLeft - 10);
          this.game.hud.toast('STARTLED!', 'The cat bolts - 10 s lost');
        }
      }
    }
    if (this.mode === 'wander') {
      this.moveCat(d, 1.6);
      this.modeT += d;
      if (Math.hypot(this.tx - this.cx, this.tz - this.cz) < 0.7 || this.modeT > 14) { this.mode = 'return'; this.tx = this.napX; this.tz = this.napZ; this.modeT = 0; }
    } else if (this.mode === 'return') {
      this.moveCat(d, 2.3);
      if (Math.hypot(this.napX - this.cx, this.napZ - this.cz) < 1) { this.mode = 'nap'; this.modeT = 0; }
    } else if (this.mode === 'flee') {
      this.moveCat(d, 4.6);
      this.modeT -= d;
      if (this.modeT <= 0) { this.mode = 'wander'; this.modeT = 0; this.pickTarget(); }
    } else if (this.mode === 'nap') {
      this.modeT += d;
      if (this.modeT > 22) { this.mode = 'wander'; this.modeT = 0; this.pickTarget(); }
    }
    // keep the cat inside its block
    this.cx = Math.max(MIN_X, Math.min(MAX_X, this.cx));
    this.cz = Math.max(MIN_Z, Math.min(MAX_Z, this.cz));
    const moving = this.mode !== 'nap' && this.mode !== 'sit';
    this.cat.position.set(this.cx, moving ? Math.abs(Math.sin(this.bobT * 9)) * 0.04 : 0, this.cz);
    this.cat.rotation.y = this.yaw;
    if (this.tail) this.tail.rotation.z = Math.sin(this.bobT * 3.2) * 0.35;
    this.cone.position.set(this.cx, 0.07, this.cz);
    this.cone.rotation.y = this.yaw;
    const seen = this.running && this.mode !== 'nap' && Math.hypot(p.x - this.cx, p.z - this.cz) < SIGHT;
    this.coneMat.color.setHex(seen ? 0xff5533 : 0xffd23f);
    this.coneMat.opacity = this.running ? (seen ? 0.3 : 0.16) : 0.1;
  }

  private stepPeds(d: number) {
    for (const v of this.peds) {
      v.t -= d;
      if (v.t <= 0) {
        v.t = 3 + Math.random() * 3;
        const a = Math.random() * Math.PI * 2;
        v.x = Math.max(MIN_X, Math.min(MAX_X, v.hx + Math.cos(a) * 4));
        v.z = Math.max(MIN_Z, Math.min(MAX_Z, v.hz + Math.sin(a) * 4));
        v.yaw = Math.atan2(v.x - v.hx, v.z - v.hz);
      }
      v.model.object.position.set(v.x, 0, v.z);
      v.model.object.rotation.y = v.yaw;
      v.model.update(d);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const player = this.game.player;
    const p = player.position;
    if (this.open()) this.blip.x = this.running ? this.cx : SX, this.blip.z = this.running ? this.cz : SZ, this.game.frameBlips.push(this.blip);

    if (this.open() && !this.running && !player.vehicle && !this.game.dead && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 22) {
      (this.game as any).interact?.offer({
        id: 'stray-cat-start', x: SX, y: 1, z: SZ, r: 4.5, priority: 3,
        label: `Follow the cat trail - feed 3 times for ${PAY.gig} dollars`,
        act: () => this.start(),
      });
    }

    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.stop(false); }
      else {
        // lost-trail check: no live print or the cat within 10 m for 20 s
        let nearTrail = Math.hypot(p.x - this.cx, p.z - this.cz) < 10;
        if (!nearTrail) for (const pr of this.prints) if (pr.active && Math.hypot(p.x - pr.x, p.z - pr.z) < 6) { nearTrail = true; break; }
        if (nearTrail) this.lostT = 0;
        else {
          this.lostT += d;
          if (this.lostT >= 20) { this.lostT = 0; this.timeLeft = Math.max(0, this.timeLeft - 10); this.game.hud.toast('TRAIL LOST', 'No fresh prints for 20 s - 10 s lost'); }
        }
        this.fadeAcc += d;
        if (this.fadeAcc >= 1) { this.fadeAcc = 0; this.fadePrints(); }
        this.setHud(`CAT ${this.feeds}/3 - ${Math.max(0, Math.ceil(this.timeLeft))}s left`);
      }
      if (this.running && this.mode === 'nap' && !player.vehicle && !this.game.dead && (p.x - this.cx) ** 2 + (p.z - this.cz) ** 2 < 22) {
        (this.game as any).interact?.offer({
          id: 'stray-cat-feed', x: this.cx, y: 1, z: this.cz, r: 4.5, priority: 4,
          label: `Feed the cat (${this.feeds + 1}/3)`,
          act: () => {
            this.feeds++;
            this.game.bus.emit('mission', { kind: 'checkpoint', id: 'stray-cat-trail' });
            if (this.feeds >= 3) this.stop(true);
            else {
              this.mode = 'wander'; this.modeT = 0; this.pickTarget();
              this.game.hud.toast('FED!', `Feed ${this.feeds}/3 - it wanders off to nap again`);
              this.sound();
            }
          },
        });
      }
    } else {
      this.setHud('');
    }
    this.stepCat(d);
    if (Math.hypot(cam.x - SX, cam.z - SZ) < 120) this.stepPeds(d);
  }

  dispose() {
    this.disposed = true;
    this.realHerd?.dispose();
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    for (const v of this.peds) this.group.remove(v.model.object);
    this.peds.length = 0;
    this.printBatch.dispose();
    this.ring?.remove();
    for (const g of this.geos) g.dispose();
    this.coneMat.dispose();
    this.hud?.remove();
    delete (this.game as any).strayCatTrail;
  }
}
