import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS } from '../entities/CharacterModel';

// Fence Line Mending - the wind picks the victim, the cow picks the weakest gap.
// Gust fronts lean a random post every second or so; the cow walks to the leaning
// post and slips through once it leans past 0.75. Mend posts with hold-E before
// she gets there: 4 mends in 4 minutes pays PAY.job, and PAY.score if she stayed penned.

const CX = 2220, CZ = -450, GY = 54.1;
const FZ = CZ - 6;               // fence line (north side of the pen)
const N = 13, SPAN = 4;          // posts, metres apart: CX-24 .. CX+24
const PEN_Z = FZ + 14;           // south rail of the pen
const RUN_S = 240, MEND_HOLD = 1.6, NEED = 4;
const NEAR = 300;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(0.14, 1.6, 0.14);
const _xAxis = new THREE.Vector3(1, 0, 0);
const _col = new THREE.Color();

interface Post { lean: number; shown: number; band: number }

export class FenceLineMending implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private posts!: InstBatch;
  private postData: Post[] = [];
  private ring: ReturnType<typeof inst.add> | null = null;
  private cow: CharacterModel;
  private cx = CX; private cz = FZ + 6; private cyaw = 0;
  private tx = CX; private tz = FZ + 6; private cowSpeed = 0;
  private running = false;
  private left = 0; private mended = 0;
  private gustAcc = 2; private thinkAcc = 0;
  private weakest = -1;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private disposed = false;

  constructor(private game: Game) {
    (game as any).fenceLineMending = this;
    this.group.name = 'fence-line-mending';
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < N; i++) this.postData.push({ lean: 0, shown: -1, band: -1 });
    this.build();
    this.cow = new CharacterModel(MODELS.man, null, 1.05);
    this.cow.applyLook({ skin: 0xf2f2f2, hair: null, hairColor: 0x8a8a8a, top: 0xf2f2f2, bottom: 0xe8e4da, shoes: 0xffffff, sleeves: 'long', legs: 'long', jacket: null, hat: null, shades: false });
    this.cow.object.position.set(this.cx, GY, this.cz);
    this.cow.whenReady.then(() => this.cow.play('idle', 0)).catch(() => {});
    this.group.add(this.cow.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private postX(i: number): number { return CX - 24 + i * SPAN; }

  private build() {
    this.posts = inst.batch('pole', N, { owner: this.group, base: new THREE.Matrix4().makeScale(0.14, 1.6, 0.14), color: 0x8a6a40 });
    const parts: THREE.BufferGeometry[] = [];
    const rail = (x: number, y: number, z: number, len: number, alongX: boolean) => {
      const g = new THREE.BoxGeometry(alongX ? len : 0.12, 0.12, alongX ? 0.12 : len).toNonIndexed();
      g.translate(x, y, z); parts.push(g);
    };
    for (let i = 0; i < N - 1; i++) {
      const mx = this.postX(i) + SPAN / 2;
      rail(mx, GY + 0.75, FZ, SPAN, true);
      rail(mx, GY + 1.35, FZ, SPAN, true);
    }
    for (const sx of [-24, 24]) {
      for (let j = 0; j < 3; j++) { rail(CX + sx, GY + 0.75, FZ + 2 + j * 4, 4, false); rail(CX + sx, GY + 1.35, FZ + 2 + j * 4, 4, false); }
    }
    for (let i = 0; i < N - 1; i++) { rail(this.postX(i) + SPAN / 2, GY + 0.75, PEN_Z, SPAN, true); rail(this.postX(i) + SPAN / 2, GY + 1.35, PEN_Z, SPAN, true); }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x8a6a40, roughness: 0.85 }));
      mesh.name = 'fence-rails';
      mesh.receiveShadow = true; mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'stall', { x: CX - 16, y: GY, z: CZ + 12, rotY: Math.PI, text: 'FENCE\nMENDING', color: 0x2f8f5b });
    props.add(this.group, 'lamp', { x: CX - 20, y: GY, z: CZ + 11 });
    props.add(this.group, 'floodlight', { x: CX + 27, y: GY, z: CZ + 4, rotY: Math.PI });
    props.add(this.group, 'barrier', { x: CX - 26, y: GY, z: FZ, rotY: Math.PI / 2, color: 0xd8322a });
    props.add(this.group, 'barrier', { x: CX + 26, y: GY, z: FZ, rotY: Math.PI / 2, color: 0xd8322a });
    props.add(this.group, 'crates', { x: CX - 12, y: GY, z: CZ + 13, rotY: 0.4 });
    this.ring = inst.add('ring', { x: CX, y: GY + 0.06, z: FZ, scale: 1.6, color: 0xff4444, owner: this.group, visible: false });
    this.refreshPosts(true);
  }

  private refreshPosts(force: boolean) {
    for (let i = 0; i < N; i++) {
      const p = this.postData[i];
      if (!force && Math.abs(p.lean - p.shown) < 0.01) continue;
      p.shown = p.lean;
      _q.setFromAxisAngle(_xAxis, p.lean * 0.38);
      _m.compose(_p.set(this.postX(i), GY, FZ), _q, _s);
      this.posts.setMatrixAt(i, _m);
      const band = p.lean < 0.35 ? 0 : p.lean < 0.75 ? 1 : 2;
      if (band !== p.band || force) {
        p.band = band;
        this.posts.setColorAt(i, _col.setHex(band === 0 ? 0x8a6a40 : band === 1 ? 0xd9822a : 0xe23b2a));
      }
    }
  }

  private windSpeed(): number {
    const w = (this.game as any).weather?.wind;
    return w && typeof w.length === 'function' ? w.length() : 2;
  }

  private gust() {
    const wind = this.windSpeed();
    const i = Math.floor(Math.random() * N);
    const p = this.postData[i];
    if (p.lean < 1) p.lean = Math.min(1, p.lean + 0.28 + wind * 0.035);
    // pressure: the weakest post keeps sinking while the wind is up
    if (this.weakest >= 0 && wind > 5) this.postData[this.weakest].lean = Math.min(1, this.postData[this.weakest].lean + 0.05);
  }

  private pickWeakest(): number {
    let best = -1, bestLean = 0.35;
    for (let i = 0; i < N; i++) if (this.postData[i].lean > bestLean) { bestLean = this.postData[i].lean; best = i; }
    return best;
  }

  private think() {
    const w = this.pickWeakest();
    if (w !== this.weakest) {
      this.weakest = w;
      if (w >= 0) {
        this.ring?.set(this.postX(w), GY + 0.06, FZ, 1.6);
        this.ring?.setVisible(true);
        if (!this.running) this.game.hud.toast('POST LEANING', this.weakestWord());
      } else this.ring?.setVisible(false);
    }
    if (w >= 0) {
      const lean = this.postData[w].lean;
      this.tx = this.postX(w); this.tz = FZ + 2.2; this.cowSpeed = lean >= 0.75 ? 2.4 : 1.7;
      if (lean >= 0.75 && Math.abs(this.cx - this.tx) < 1.2 && Math.abs(this.cz - this.tz) < 1.2) {
        this.tx = this.postX(w); this.tz = FZ - 7; this.cowSpeed = 2.4; // push through the gap
      }
    } else if (Math.hypot(this.tx - this.cx, this.tz - this.cz) < 1) {
      this.tx = CX - 18 + Math.random() * 36; this.tz = FZ + 3 + Math.random() * 10; this.cowSpeed = 1.2;
    }
  }

  private weakestWord(): string {
    if (this.weakest < 0) return '';
    return this.postX(this.weakest) < CX - 4 ? 'West post is leaning - mend it!' : this.postX(this.weakest) > CX + 4 ? 'East post is leaning - mend it!' : 'Middle post is leaning - mend it!';
  }

  start() {
    if (this.disposed || this.running) return;
    if (!charge(this.game, PAY.petty, 'fence mending entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry fee`); return; }
    this.running = true; this.left = RUN_S; this.mended = 0;
    for (const p of this.postData) p.lean = 0;
    this.refreshPosts(true);
    this.cx = CX; this.cz = FZ + 6; this.tx = CX; this.tz = FZ + 6;
    this.weakest = -1; this.ring?.setVisible(false);
    this.gustAcc = 3;
    this.game.bus.emit('mission', { kind: 'start', id: 'fence-line-mending', text: 'Mend 4 posts before the cow escapes' });
    this.game.hud.toast('FENCE LINE', `Mend ${NEED} posts - ${Math.round(RUN_S / 60)} minutes`);
    this.setHud('');
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.setHud('');
  }

  private mend(i: number) {
    const p = this.postData[i];
    if (p.lean < 0.35) return;
    p.lean = 0;
    this.refreshPosts(false);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.postX(i), GY + 1, FZ) }); } catch { /* audio optional */ }
    if (this.running) {
      this.mended++;
      this.game.hud.toast('POST MENDED', `${this.mended}/${NEED}`);
    }
  }

  private finish(escaped: boolean) {
    this.running = false;
    if (escaped) {
      const took = takeUpTo(this.game, PAY.petty, 'cow escaped');
      if (this.mended >= NEED) { this.game.bus.emit('cash', { amount: PAY.job, reason: 'fence mending' }); this.game.hud.toast('COW ESCAPED', `Fence paid ${PAY.job} dollars, cow cost ${took} dollars`); }
      else this.game.hud.toast('COW ESCAPED', `Cost ${took} dollars - mend the weakest post`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'fence-line-mending' });
    } else if (this.mended >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'fence mending - cow penned' });
      this.game.hud.toast('COW PENNED', `+${PAY.score} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'fence-line-mending' });
    } else {
      this.game.hud.toast('TIME UP', `${this.mended}/${NEED} posts mended`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'fence-line-mending' });
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.running; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);

    this.gustAcc += d;
    if (this.gustAcc >= 1) {
      this.gustAcc -= 1;
      const wind = this.windSpeed();
      if (this.running || wind > 3.2 || Math.random() < 0.25) this.gust();
      this.refreshPosts(false);
    }
    this.thinkAcc += d;
    if (this.thinkAcc >= 1) { this.thinkAcc = 0; this.think(); }

    if (this.running) {
      this.left -= d;
      const w = this.weakestWord();
      this.setHud(`MEND ${this.mended}/${NEED} - ${Math.ceil(Math.max(0, this.left))}s left${w ? ' - ' + w : ''}`);
      if (this.left <= 0) this.finish(false);
    }

    // cow
    const dx = this.tx - this.cx, dz = this.tz - this.cz, dist = Math.hypot(dx, dz);
    let speed = 0;
    if (dist > 0.4) {
      speed = Math.min(this.cowSpeed, dist / Math.max(d, 0.001));
      this.cx += (dx / dist) * speed * d; this.cz += (dz / dist) * speed * d;
      this.cyaw = Math.atan2(dx, dz);
    }
    this.cow.object.position.set(this.cx, GY, this.cz);
    this.cow.object.rotation.y = this.cyaw;
    this.cow.locomote(speed);
    this.cow.update(d);
    if (this.running && this.cz < FZ - 0.5) { this.finish(true); return; }

    if (this.running) this.game.frameBlips.push(this.blip);

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!onFoot) return;
    const interact = (this.game as any).interact;
    if (!interact) return;
    const h = this.game.gfx.timeOfDay;
    if (!this.running && h >= 8 && h < 18 && (p.x - (CX - 16)) ** 2 + (p.z - (CZ + 12)) ** 2 < 64) {
      interact.offer({ id: 'fence-line-mending-start', x: CX - 16, y: GY + 1, z: CZ + 12, r: 5, priority: 4,
        label: `Mend the fence - ${PAY.petty} dollars entry`, act: () => this.start() });
    }
    for (let i = 0; i < N; i++) {
      if (this.postData[i].lean < 0.35) continue;
      const px = this.postX(i);
      if ((p.x - px) ** 2 + (p.z - FZ) ** 2 < 10.2) {
        interact.offer({ id: `fence-line-mending-post-${i}`, x: px, y: GY + 1, z: FZ, r: 3.2, priority: 7, hold: MEND_HOLD,
          label: this.running ? `Mend post ${this.mended + 1}/${NEED}` : 'Mend leaning post', act: () => this.mend(i) });
      }
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, running: this.running, mended: this.mended, weakest: this.weakest, weakestLean: this.weakest >= 0 ? this.postData[this.weakest].lean : 0, left: this.left, cowZ: this.cz, posts: N };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.posts?.dispose();
    this.ring?.remove();
    this.ring = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.name === 'fence-rails') m.geometry.dispose();
    });
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).fenceLineMending;
  }
}
