import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const LX = 41, LZ = -205; // pigeon loft (fallback rooftop pad)
const OPEN_H = 9, CLOSE_H = 17, WIND_H = 19;
const HEIST_T = 240;
const BOXES = [
  { x: -27, z: -152 },
  { x: 93.5, z: -228 },
  { x: 20, z: -236 },
];
const BIRD_COLORS = [0xf2f2f2, 0x9aa3ad, 0xffb03a];

type BirdState = 'loft' | 'flying' | 'waiting' | 'returning' | 'done';

interface Bird { state: BirdState; x: number; y: number; z: number; }

export class PigeonPostHeist implements System {
  static anchor = { x: LX, z: LZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private target = 0; // box / bird currently in play
  private swapped = 0;
  private hawkStolen = false;
  private hawkDone = false;
  private hawkT = 0; // time in heist when hawk strikes
  private hawkAngle = 0;
  private birds: Bird[] = [];
  private hawk: CharacterModel | null = null;
  private hawkPos = new THREE.Vector3(LX, 0, LZ);
  private loftRing!: InstHandle;
  private boxRings: InstHandle[] = [];
  private beam!: InstHandle;
  private birdBatch!: InstBatch;
  private blip: Blip = { x: LX, z: LZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private hudT = 0;
  private tmpM = new THREE.Matrix4();
  private tmpC = new THREE.Color();
  private geos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).pigeonPostHeist = this;
    this.group.name = 'pigeon-post-heist';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.loftRing = inst.add('ring', { x: LX, y: 0.06, z: LZ, scale: 4, color: 0xffd23f, owner: this.group });
    this.beam = inst.add('beam', { x: LX, y: 0, z: LZ, sx: 1.2, sy: 22, sz: 1.2, color: 0xffd23f, owner: this.group, visible: false });
    for (const b of BOXES) this.boxRings.push(inst.add('ring', { x: b.x, y: 0.06, z: b.z, scale: 2.6, color: 0xffd23f, owner: this.group, visible: false }));
    this.birdBatch = inst.batch('orb', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.45, 0.45) });
    this.birdBatch.visible = false;
    for (let i = 0; i < 3; i++) { this.birds.push({ state: 'loft', x: LX, y: 6, z: LZ }); this.birdBatch.setColorAt(i, this.tmpC.setHex(BIRD_COLORS[i])); }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material) {
    const list = parts.filter(Boolean);
    if (!list.length) return;
    const geo = mergeGeometries(list, false);
    list.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private box(w: number, h: number, d: number, x: number, y: number, z: number, ry = 0): THREE.BufferGeometry {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    return g;
  }

  private build() {
    const wood: THREE.BufferGeometry[] = [];
    const dark: THREE.BufferGeometry[] = [];
    const post: THREE.BufferGeometry[] = [];
    // Rooftop loft: raised platform, coop, perches
    wood.push(this.box(9, 0.4, 7, LX, 0.2, LZ), this.box(6, 1.8, 4.5, LX, 1.3, LZ - 1), this.box(0.3, 1.2, 0.3, LX - 3, 1.2, LZ + 2.4), this.box(0.3, 1.2, 0.3, LX + 3, 1.2, LZ + 2.4), this.box(4, 0.15, 0.15, LX, 2.0, LZ + 2.4));
    dark.push(this.box(6.6, 0.25, 5.1, LX, 2.35, LZ - 1), this.box(0.2, 1.6, 4.5, LX - 3.1, 1.3, LZ - 1), this.box(0.2, 1.6, 4.5, LX + 3.1, 1.3, LZ - 1), this.box(2.2, 1.1, 0.15, LX, 1.1, LZ + 1.3));
    // Post boxes: post + green box + yellow lid
    for (const b of BOXES) {
      post.push(this.box(0.22, 1.4, 0.22, b.x, 0.7, b.z));
      dark.push(this.box(1.2, 1.1, 1.0, b.x, 1.95, b.z), this.box(1.3, 0.18, 1.1, b.x, 2.55, b.z));
    }
    this.merged(wood, mats.std({ color: 0x8a5a3a, roughness: 0.85 }));
    this.merged(dark, mats.std({ color: 0x2f6b4f, roughness: 0.7 }));
    this.merged(post, mats.std({ color: 0x6b6f76, roughness: 0.6, metalness: 0.4 }));
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private windy() { const h = this.game.gfx.timeOfDay; return h >= CLOSE_H && h < WIND_H; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string, x: number, z: number, vol = 0.45) {
    (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(x, 2, z) });
  }

  private startHeist() {
    if (this.active || !this.open()) return;
    this.active = true; this.timeLeft = HEIST_T; this.target = 0; this.swapped = 0;
    this.hawkStolen = false; this.hawkDone = false; this.hawkT = 22 + Math.random() * 10;
    this.birds.forEach((b) => { b.state = 'loft'; b.x = LX; b.y = 6; b.z = LZ; });
    this.birdBatch.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'pigeon-post-heist', text: 'Race the pigeons, steal the post' });
    this.game.bus.emit('toast', { big: 'PIGEON POST HEIST', small: `Release 3 birds, swap 3 satchels - +${PAY.gig} dollars` });
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', LX, LZ);
    this.releaseBird();
  }

  private releaseBird() {
    const b = this.birds[this.target];
    if (!b || b.state !== 'loft') return;
    b.state = 'flying';
    this.game.hud.toast(`PIGEON ${this.target + 1} RELEASED`, `Follow the blip to post box ${this.target + 1}`);
  }

  private fail(reason: string) {
    this.active = false; this.birdBatch.visible = false; this.beam.setVisible(false);
    this.boxRings.forEach((h) => h.setVisible(false));
    this.game.bus.emit('mission', { kind: 'fail', id: 'pigeon-post-heist' });
    this.game.bus.emit('toast', { big: 'HEIST FAILED', small: reason });
    this.setHud('');
  }

  private finish() {
    this.active = false;
    this.birdBatch.visible = false; this.beam.setVisible(false);
    this.boxRings.forEach((h) => h.setVisible(false));
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'pigeon post heist' });
    this.game.bus.emit('crime', { kind: 'pigeon-post-heist', heat: 30, position: this.game.player.position.clone() });
    this.game.bus.emit('mission', { kind: 'pass', id: 'pigeon-post-heist' });
    this.game.bus.emit('toast', { big: 'POST STOLEN!', small: `+${PAY.gig} dollars - all 3 satchels banked` });
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', LX, LZ);
    this.setHud('');
  }

  private swapSatchel() {
    const b = this.birds[this.target];
    if (!b || b.state !== 'waiting' || this.hawkStolen) return;
    b.state = 'returning'; this.swapped++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'satchel swap' });
    this.game.bus.emit('crime', { kind: 'satchel-swap', heat: 10, position: this.game.player.position.clone() });
    this.game.hud.toast(`SATCHEL ${this.swapped}/3`, `+${PAY.petty} dollars - bird returns to the loft`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', BOXES[this.target].x, BOXES[this.target].z);
    if (this.swapped >= 3) { this.finish(); return; }
    this.target++;
    this.releaseBird(); // the next bird starts at once: the one on its way home is no longer watched
  }

  private hawkStrike() {
    this.hawkStolen = true; this.hawkDone = true;
    this.game.hud.toast('HAWK STRIKE!', 'A hawk stole the satchel - hold to trade a chip back');
    this.game.bus.emit('toast', { big: 'HAWK STRIKE!', small: 'Trade a chip at the circling falconer' });
    this.spawnHawk();
  }

  private spawnHawk() {
    if (this.hawk) { this.group.remove(this.hawk.object); this.hawk = null; }
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('gang', false, () => 0.31));
    m.whenReady.then(() => { if (!this.disposed && this.hawk === m) m.play('walk', 0); }).catch(() => {});
    this.group.add(m.object);
    this.hawk = m;
  }

  private tradeChip() {
    if (!this.hawkStolen) return;
    this.hawkStolen = false;
    this.game.hud.toast('CHIP TRADED', 'Satchel recovered - the box is live again');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', this.hawkPos.x, this.hawkPos.z);
    if (this.hawk) { this.group.remove(this.hawk.object); this.hawk = null; }
  }

  private windOffset(out: THREE.Vector3, t: number) {
    if (!this.windy()) { out.set(0, 0, 0); return; }
    const a = t * 0.35;
    out.set(Math.sin(a) * 10, 0, Math.cos(a * 0.8) * 10);
  }

  private flyBird(b: Bird, tx: number, ty: number, tz: number, dt: number, speed: number): boolean {
    const dx = tx - b.x, dy = ty - b.y, dz = tz - b.z;
    const d = Math.hypot(dx, dy, dz);
    if (d < 1.2) { b.x = tx; b.y = ty; b.z = tz; return true; }
    const s = Math.min(d, speed * dt);
    b.x += (dx / d) * s; b.y += (dy / d) * s; b.z += (dz / d) * s;
    return false;
  }

  private updateActive(dt: number) {
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.fail('The post run closed before the last satchel'); return; }
    const t = this.game.time;
    const wind = new THREE.Vector3();
    this.windOffset(wind, t);
    const bird = this.birds[this.target];
    if (bird) {
      const box = BOXES[this.target];
      if (bird.state === 'flying') {
        // Wind pushes the bird up to 10 m off the box on windy hours (17:00-19:00)
        if (this.flyBird(bird, box.x + wind.x, 9, box.z + wind.z, dt, 20)) bird.state = 'waiting';
      } else if (bird.state === 'waiting' && !this.hawkStolen) {
        // Settle onto the box once the wind eases the bird back in
        this.flyBird(bird, box.x, 3, box.z, dt, 8);
      } else if (bird.state === 'returning') {
        if (this.flyBird(bird, LX, 6, LZ, dt, 24)) { bird.state = 'done'; this.releaseBird(); }
      }
    }
    // Hawk strikes once, mid-heist, while a bird is out
    if (!this.hawkDone && t > 0 && HEIST_T - this.timeLeft > this.hawkT && bird && bird.state !== 'done') this.hawkStrike();
    // Hawk / falconer circles the current box
    if (this.hawkStolen && this.hawk) {
      this.hawkAngle += dt * 0.12; // a slow walk: he has to be caught up with and held for one second
      const box = BOXES[this.target];
      this.hawkPos.set(box.x + Math.cos(this.hawkAngle) * 6, 0, box.z + Math.sin(this.hawkAngle) * 6);
      this.hawk.object.position.copy(this.hawkPos);
      this.hawk.object.rotation.y = -this.hawkAngle + Math.PI / 2;
      if (this.game.time * 0.1 > 0) this.hawk.update(dt);
    }
    // Markers: one blip, rings only on the live box, beam on it
    const box = BOXES[this.target];
    const hawk = this.hawkStolen && !!this.hawk; this.blip.x = hawk ? this.hawkPos.x : box.x; this.blip.z = hawk ? this.hawkPos.z : box.z; this.blip.color = this.hawkStolen ? '#ff5555' : '#ffd23f'; this.blip.size = 8;
    this.game.frameBlips.push(this.blip);
    this.boxRings.forEach((h, i) => h.setVisible(i === this.target));
    if (this.boxRings[this.target]) this.boxRings[this.target].setColor(this.hawkStolen ? 0xff5555 : 0xffd23f);
    this.beam.set(box.x, 0, box.z, 1); this.beam.setVisible(true);
    // Birds as one orb batch
    this.birds.forEach((b, i) => {
      const vis = b.state !== 'loft' && b.state !== 'done';
      this.tmpM.makeTranslation(b.x, b.y + Math.sin(t * 6 + i * 2) * 0.15, b.z);
      this.birdBatch.setMatrixAt(i, this.tmpM);
      this.birdBatch.count = 3;
      void vis;
    });
    // Player actions
    const p = this.game.player;
    const nearBox = Math.hypot(p.position.x - box.x, p.position.z - box.z) < 4.5;
    if (this.hawkStolen && this.hawk) {
      const dH = Math.hypot(p.position.x - this.hawkPos.x, p.position.z - this.hawkPos.z);
      if (dH < 5 && !p.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'pigeon-post-trade-chip', x: this.hawkPos.x, y: 1, z: this.hawkPos.z, r: 5, priority: 6, hold: 1,
          label: 'Trade a chip for the stolen satchel', act: () => this.tradeChip(),
        });
      }
    } else if (nearBox && bird && bird.state === 'waiting' && !p.vehicle && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'pigeon-post-swap', x: box.x, y: 1, z: box.z, r: 4.5, priority: 5, hold: 1,
        label: `Swap satchel ${this.target + 1}/3 - +${PAY.petty} dollars`, act: () => this.swapSatchel(),
      });
    }
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.15;
      const state = this.hawkStolen ? 'HAWK HAS THE SATCHEL - trade a chip'
        : bird?.state === 'flying' ? `Pigeon ${this.target + 1} en route - follow the blip`
        : bird?.state === 'waiting' ? `Pigeon ${this.target + 1} landed - hold to swap the satchel`
        : 'Bird returning to the loft';
      this.setHud(`PIGEON POST  ${Math.max(0, Math.ceil(this.timeLeft))} s  ·  ${this.swapped}/3 SATCHELS  ·  ${state}${this.windy() ? '  ·  WINDY!' : ''}`);
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - LX, cam.z - LZ) > 400) {
      this.group.visible = false; this.setHud(''); return;
    }
    this.group.visible = true;
    if (this.active) { this.updateActive(dt); return; }
    // Idle: loft always visible, closed hours still say so
    this.loftRing.setVisible(true);
    this.beam.setVisible(false);
    this.boxRings.forEach((h) => h.setVisible(false));
    this.birdBatch.visible = false;
    const p = this.game.player;
    if (Math.hypot(cam.x - LX, cam.z - LZ) < 260) {
      this.blip.x = LX; this.blip.z = LZ; this.blip.color = this.open() ? '#ffd23f' : '#8a8f99'; this.blip.size = 8;
      this.game.frameBlips.push(this.blip);
    }
    if (!this.open()) {
      this.setHud(this.windy() ? 'PIGEON LOFT CLOSED - windy hour, birds drift 10 m' : `PIGEON LOFT  ·  open ${OPEN_H}:00-${CLOSE_H}:00`);
      return;
    }
    if (p.vehicle || this.game.dead) { this.setHud(''); return; }
    if (Math.hypot(p.position.x - LX, p.position.z - LZ) < 5) {
      (this.game as any).interact?.offer({
        id: 'pigeon-post-start', x: LX, y: 1, z: LZ, r: 5, priority: 4,
        label: `Release the pigeons - 3 satchels, +${PAY.gig} dollars`, act: () => this.startHeist(),
      });
      this.setHud(`PIGEON LOFT  ·  3 birds, 4 minutes, +${PAY.gig} dollars`);
    } else this.setHud('');
  }

  debug() { return { active: this.active, visible: this.group.visible, target: this.target, swapped: this.swapped, hawkStolen: this.hawkStolen, open: this.open(), windy: this.windy() }; }
  busy() { return this.active; }

  dispose() {
    this.disposed = true; this.active = false;
    if (this.hawk) { this.group.remove(this.hawk.object); this.hawk = null; }
    this.hud?.remove();
    this.loftRing.remove(); this.beam.remove();
    this.boxRings.forEach((h) => h.remove());
    this.birdBatch.dispose();
    this.geos.forEach((g) => g.dispose());
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).pigeonPostHeist;
  }
}
