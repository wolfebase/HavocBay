// clearing: 24
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo, pay } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -176, CZ = -1342;
const NEAR = 300;
const RUN_TIME = 240;
const RING_OFF: [number, number][] = [[-13, -12], [13, -12], [-13, 10], [13, 10]];
const RING_COL = [0xff4455, 0xffaa33, 0x44dd77, 0x33aaff];
const GUST_CHOICES = [-1, -0.55, 0, 0.55, 1];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = geo.attributes.position.count, arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class PaperPlanePost implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private plane = new THREE.Group();
  private letterMesh: THREE.Mesh | null = null;
  private gustLine!: THREE.Mesh;
  private flags: THREE.Mesh[] = [];
  private rings!: InstBatch;
  private folk: CharacterModel[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private running = false;
  private phase: 'ready' | 'flying' | 'returning' = 'ready';
  private timeLeft = 0;
  private letters = 0;
  private misses = 0;
  private jobPaid = false;
  private hitRing: boolean[] = [false, false, false, false];
  private flashT: number[] = [0, 0, 0, 0];
  private px = CX; private py = 43.2; private pz = CZ + 14;
  private gust = 0;
  private gustT = 0;
  private retT = 0;
  private t = 0;

  constructor(private game: Game) {
    (game as any).paperPlaneGustPost = this;
    this.group.name = 'paper-plane-post';
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.placePlane();
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 40.0;
  }

  private box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    g.translate(x, y, z);
    return tint(g, hex);
  }

  private build() {
    const gy = this.ground(CX, CZ);
    // Static dressing: flag poles, ring posts, launch ramp, crates stack - one merged mesh.
    const parts: THREE.BufferGeometry[] = [];
    const flagSpots: [number, number][] = [[-18, -16], [18, -16], [-18, 2], [18, 2], [-8, -18], [8, -18]];
    for (const [dx, dz] of flagSpots) {
      const x = CX + dx, z = CZ + dz, y = this.ground(x, z);
      parts.push(this.box(0.12, 3.4, 0.12, x, y + 1.7, z, 0x6b4a2e));
      parts.push(this.box(0.5, 0.12, 0.12, x + 0.22, y + 3.32, z, 0x8a5f38));
    }
    for (const [dx, dz] of RING_OFF) {
      const x = CX + dx, z = CZ + dz, y = this.ground(x, z);
      parts.push(this.box(0.2, 1.1, 0.2, x - 2.4, y + 0.55, z, 0x5a4632));
      parts.push(this.box(0.2, 1.1, 0.2, x + 2.4, y + 0.55, z, 0x5a4632));
      parts.push(this.box(5.2, 0.14, 0.14, x, y + 1.05, z, 0xd8d8d8));
    }
    parts.push(this.box(1.6, 0.35, 3.2, CX, gy + 0.18, CZ + 14, 0x9a6b3a));
    parts.push(this.box(1.9, 0.18, 0.5, CX, gy + 0.42, CZ + 12.6, 0xc98f3a));
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Drop rings: one inst batch of 4.
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2) });
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(CX + RING_OFF[i][0], this.ground(CX + RING_OFF[i][0], CZ + RING_OFF[i][1]) + 0.08, CZ + RING_OFF[i][1]);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(RING_COL[i]));
    }
    // Gust line: a thin marker that points where the current gust pushes.
    const gl = new THREE.BoxGeometry(7, 0.07, 0.14);
    this.myGeos.push(gl);
    this.gustLine = new THREE.Mesh(gl, mats.unique({ color: 0xffe9a8, emissive: 0xffc93c, emissiveIntensity: 0.9, roughness: 0.5 }));
    this.gustLine.visible = false;
    this.group.add(this.gustLine);
    // Flags: small cloth quads on the poles, rotated by the gust.
    const flagGeo = new THREE.PlaneGeometry(0.85, 0.55);
    this.myGeos.push(flagGeo);
    const flagMat = mats.unique({ color: 0xff5533, emissive: 0x661111, emissiveIntensity: 0.4, side: THREE.DoubleSide, roughness: 0.8 });
    for (const [dx, dz] of flagSpots) {
      const x = CX + dx, z = CZ + dz, y = this.ground(x, z);
      const f = new THREE.Mesh(flagGeo, flagMat);
      f.position.set(x + 0.48, y + 3.05, z);
      this.group.add(f);
      this.flags.push(f);
    }
    // The paper plane: two folded wings and a body.
    const wingMat = mats.std({ color: 0xf5f2e8, roughness: 0.7, side: THREE.DoubleSide });
    const w1 = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.03, 0.85), wingMat);
    w1.position.set(-0.42, 0.06, 0); w1.rotation.z = 0.42;
    const w2 = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.03, 0.85), wingMat);
    w2.position.set(0.42, 0.06, 0); w2.rotation.z = -0.42;
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.05, 1.1), mats.std({ color: 0xe8dfc8, roughness: 0.7 }));
    this.myGeos.push(w1.geometry, w2.geometry, body.geometry);
    this.plane.add(w1, w2, body);
    const lg = new THREE.BoxGeometry(0.34, 0.05, 0.24);
    this.myGeos.push(lg);
    this.letterMesh = new THREE.Mesh(lg, mats.std({ color: 0xffd23f, roughness: 0.8 }));
    this.letterMesh.position.set(0, -0.14, 0.1);
    this.letterMesh.visible = false;
    this.plane.add(this.letterMesh);
    this.plane.visible = false;
    this.group.add(this.plane);
    // PropKit dressing.
    props.add(this.group, 'stall', { x: CX, y: this.ground(CX, CZ), z: CZ + 6, rotY: 0.2, text: 'PAPER POST', color: 0xffc93c });
    props.add(this.group, 'lamp', { x: CX - 4, y: this.ground(CX - 4, CZ + 4), z: CZ + 4, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 7, y: this.ground(CX + 7, CZ - 6), z: CZ - 6, rotY: -0.6, color: 0xffe9a8 });
    props.add(this.group, 'crates', { x: CX + 4.5, y: this.ground(CX + 4.5, CZ + 5), z: CZ + 5, rotY: -0.3, color: 0xc98f3a });
    props.add(this.group, 'bench', { x: CX - 6, y: this.ground(CX - 6, CZ - 2), z: CZ - 2, rotY: 0.4, color: 0x8a5a3a });
    // Post kids.
    const spots: [number, number, number][] = [[-3.5, 3, 0.5], [3.5, 3.5, -0.6], [-4, -5, 0.2], [4, -4, 2.4]];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.11));
      const x = CX + spots[i][0], z = CZ + spots[i][1];
      m.object.position.set(x, this.ground(x, z), z);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.folk.push(m);
    }
    void gy;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }

  private snd(file: string, vol = 0.5) {
    (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: vol, position: new THREE.Vector3(CX, this.ground(CX, CZ) + 2, CZ) });
  }

  private placePlane() {
    this.px = CX; this.pz = CZ + 14; this.py = this.ground(CX, CZ) + 3.2;
    this.plane.position.set(this.px, this.py, this.pz);
    this.plane.rotation.set(0, Math.PI, 0);
    this.plane.visible = false;
    this.gustLine.visible = false;
  }

  private newGust() {
    this.gust = GUST_CHOICES[Math.floor(Math.random() * GUST_CHOICES.length)];
    this.gustT = 3;
  }

  start() {
    if (this.running) { this.launch(); return; }
    if (!this.open()) { this.game.hud.toast('PAPER POST CLOSED', 'Open 10:00 to 18:00'); return; }
    if (!charge(this.game, PAY.petty, 'paper plane entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.letters = 0; this.misses = 0; this.jobPaid = false;
    this.hitRing.fill(false); this.flashT.fill(0);
    this.timeLeft = RUN_TIME; this.running = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'paper-plane-post', text: 'Ride the gusts, drop the letters' });
    this.game.hud.toast('PAPER POST', 'Launch, ride the gust, drop over a ring');
    this.launch();
  }

  stop() { this.endRun(false); }

  launch() {
    if (!this.running || this.phase !== 'ready') return;
    this.phase = 'flying';
    this.px = CX; this.pz = CZ + 14; this.py = this.ground(CX, CZ) + 3.4;
    this.letterMesh!.visible = true;
    this.plane.visible = true;
    this.newGust();
    this.snd('click_003.ogg', 0.45);
  }

  private drop() {
    if (!this.running || this.phase !== 'flying') return;
    let best = -1, bestD = 2.3 * 2.3;
    for (let i = 0; i < 4; i++) {
      const dx = this.px - (CX + RING_OFF[i][0]), dz = this.pz - (CZ + RING_OFF[i][1]);
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD) { bestD = d2; best = i; }
    }
    if (best >= 0) {
      this.letters++;
      if (!this.hitRing[best]) this.hitRing[best] = true;
      this.flashT[best] = 1.2;
      pay(this.game, PAY.petty, 'paper plane letter dropped');
      this.snd('confirmation_001.ogg', 0.5);
      if (this.letters === 4 && !this.jobPaid) {
        this.jobPaid = true;
        pay(this.game, PAY.job, 'four letters dropped');
        this.game.hud.toast('FOUR LETTERS', `Bonus +${PAY.job} dollars`);
      } else this.game.hud.toast('LETTER IN', `+${PAY.petty} dollars - ${this.letters} of 4`);
    } else {
      this.misses++;
      const lost = takeUpTo(this.game, PAY.petty, 'letter dropped off ring');
      this.snd('back_001.ogg', 0.6);
      this.game.hud.toast('OFF THE RING', lost > 0 ? `-${lost} dollars, plane returns` : 'Plane returns');
    }
    this.returnPlane();
  }

  private returnPlane() {
    this.phase = 'returning';
    this.retT = 1.1;
    this.letterMesh!.visible = false;
    this.gustLine.visible = false;
  }

  private endRun(success: boolean) {
    if (!this.running) return;
    this.running = false;
    this.phase = 'ready';
    this.placePlane();
    this.setHud('');
    if (success) {
      if (this.misses === 0 && this.hitRing.every(Boolean)) {
        pay(this.game, PAY.score, 'flawless gust post');
        this.game.hud.toast('FLAWLESS GUST POST', `All rings, no misses - +${PAY.score} dollars`);
      } else this.game.hud.toast('POST DONE', `${this.letters} letters delivered`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'paper-plane-post' });
    } else {
      this.game.hud.toast('SHIFT OVER', `${this.letters} of 4 letters delivered`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'paper-plane-post' });
    }
  }

  private finishIfDone() {
    if (this.letters >= 4) this.endRun(true);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.running || this.phase !== 'ready'; }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    this.t += d;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const open = this.open();
    if (this.running && !open) this.endRun(false);
    const nearStall = (p.x - CX) ** 2 + (p.z - (CZ + 6)) ** 2 < 49;
    // Offers: entry, launch, drop (all tap-friendly).
    if (!this.game.player.vehicle && !this.game.dead) {
      const inter = (this.game as any).interact;
      if (inter && open && !this.running && nearStall) {
        inter.offer({ id: 'paper-post-entry', x: CX, y: 1, z: CZ + 6, r: 5, priority: 3, label: `Run the paper post - ${PAY.petty} dollars`, act: () => this.start() });
      } else if (inter && this.running && this.phase === 'ready' && nearStall) {
        inter.offer({ id: 'paper-post-launch', x: CX, y: 1, z: CZ + 6, r: 5, priority: 4, hold: 1.2, label: 'Launch the plane', act: () => this.launch() });
      } else if (inter && this.running && this.phase === 'flying') {
        inter.offer({ id: 'paper-post-drop', x: this.px, y: 1, z: this.pz, r: 45, priority: 6, label: 'Drop the letter', act: () => this.drop() });
      }
    }
    if (open) this.game.frameBlips.push(this.blip);
    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.endRun(false); return; }
      const gustTxt = this.phase === 'flying' ? (this.gust > 0.3 ? 'gust RIGHT' : this.gust < -0.3 ? 'gust LEFT' : 'gust steady') : 'ready';
      this.setHud(`LETTERS ${this.letters}/4 - ${Math.ceil(this.timeLeft)}s - ${gustTxt}`);
    } else this.setHud('');
    // Flying: forward, gust pushes sideways, gentle descent.
    if (this.phase === 'flying') {
      this.gustT -= d;
      if (this.gustT <= 0) this.newGust();
      this.pz -= 7.5 * d;
      this.px += this.gust * 5.5 * d;
      if (this.px < CX - 20) this.px = CX - 20;
      if (this.px > CX + 20) this.px = CX + 20;
      this.py = Math.max(this.ground(CX, CZ) + 1.6, this.py - 0.55 * d);
      this.plane.position.set(this.px, this.py + Math.sin(this.t * 6) * 0.08, this.pz);
      this.plane.rotation.set(Math.sin(this.t * 5) * 0.08, Math.PI - this.gust * 0.35, this.gust * 0.3);
      this.gustLine.visible = true;
      this.gustLine.position.set(this.px, this.py + 0.5, this.pz);
      this.gustLine.rotation.y = Math.atan2(this.gust, -1);
      if (this.pz < CZ - 20) this.returnPlane();
    } else if (this.phase === 'returning') {
      this.retT -= d;
      if (this.retT <= 0) { this.phase = 'ready'; this.placePlane(); this.finishIfDone(); }
    }
    // Ring flashes after a hit.
    for (let i = 0; i < 4; i++) {
      if (this.flashT[i] > 0) {
        this.flashT[i] -= d;
        this.rings.setColorAt(i, _c.setHex(this.flashT[i] > 0 ? 0x3cdc5a : (this.hitRing[i] ? 0xffd23f : RING_COL[i])));
      }
    }
    // Flags show the wind: swing with the gust, flutter always.
    const gustAngle = Math.atan2(this.gust, 1);
    for (let i = 0; i < this.flags.length; i++) {
      const f = this.flags[i];
      f.rotation.y = gustAngle + Math.sin(this.t * 7 + i * 1.3) * 0.25;
      f.rotation.x = Math.sin(this.t * 9 + i * 2.1) * 0.18;
    }
    if (dx * dx + dz * dz < 120 * 120) for (const f of this.folk) f.update(d);
  }

  debug() {
    return { active: this.running || this.phase !== 'ready', visible: this.group.visible, running: this.running, phase: this.phase, letters: this.letters, misses: this.misses, gust: this.gust, px: Math.round(this.px), pz: Math.round(this.pz), open: this.open(), timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.rings?.dispose();
    this.hud?.remove();
    delete (this.game as any).paperPlaneGustPost;
  }
}
