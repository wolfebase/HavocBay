import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -106, CZ = -904;
const NEAR = 300;
const SESSION = 240;
const DIRX = -0.7071, DIRZ = -0.7071; // mouth -> far chamber
const PERPX = 0.7071, PERPZ = -0.7071;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

interface Bat { cx: number; cz: number; r: number; ph: number; sp: number; y: number; reveal: number; screamed: boolean; }

export class EchoCaveBats implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private gy = 31.6;
  private bats: Bat[] = [];
  private batBatch!: InstBatch;
  private ringBatch!: InstBatch;
  private coneBatch!: InstBatch;
  private pingH!: InstHandle;
  private surveyH!: InstHandle;
  private bells: THREE.Group[] = [];
  private bellMats: THREE.MeshStandardMaterial[] = [];
  private bellFlash = [0, 0, 0];
  private researchers: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private blip: Blip = { x: CX, z: CZ, color: '#7de8ff', size: 9 };
  private running = false;
  private timeLeft = 0;
  private sx = CX + 8; private sz = CZ + 8;
  private pingCd = 0; private pingAnim = 0;
  private wakeT = 0; private woke = false;
  private nextBell = 0;
  private pings = 0;
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).echoCaveBats = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep 31.6 */ }
    this.group.name = 'echo-cave-bats';
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private chamber(t: number): [number, number] { return [CX + 8 + DIRX * t, CZ + 8 + DIRZ * t]; }

  private build() {
    const gy = this.gy;
    // Rock chambers: merged dodecahedron boulders in a ring per chamber, with a gap facing the path.
    const parts: THREE.BufferGeometry[] = [];
    for (let ci = 0; ci < 4; ci++) {
      const [cx, cz] = this.chamber(ci * 12);
      for (let i = 0; i < 11; i++) {
        const a = (i / 11) * Math.PI * 2;
        if (ci > 0 && Math.abs(Math.atan2(Math.sin(a - Math.atan2(-DIRZ, -DIRX)), Math.cos(a - Math.atan2(-DIRZ, -DIRX)))) < 0.45) continue;
        if (ci < 3 && Math.abs(Math.atan2(Math.sin(a - Math.atan2(DIRZ, DIRX)), Math.cos(a - Math.atan2(DIRZ, DIRX)))) < 0.45) continue;
        const r = 5.4 + ((i * 37 + ci * 13) % 5) * 0.35;
        const g = new THREE.DodecahedronGeometry(1, 0).toNonIndexed();
        const sc = 1.1 + ((i * 7 + ci * 3) % 4) * 0.35;
        _q.setFromAxisAngle(_up, a * 1.7);
        _m.compose(_p.set(cx + Math.cos(a) * r, gy + 1.1, cz + Math.sin(a) * r), _q, _s.set(sc, sc * (0.8 + (i % 3) * 0.2), sc));
        g.applyMatrix4(_m);
        parts.push(g);
      }
      // Dark floor disc for each chamber.
      const disc = new THREE.CircleGeometry(5.2, 20).rotateX(-Math.PI / 2);
      disc.translate(cx, gy + 0.05, cz);
      this.myGeos.push(disc);
      const floor = new THREE.Mesh(disc, mats.std({ color: 0x1c1a16, roughness: 1 }));
      floor.receiveShadow = true; floor.matrixAutoUpdate = false; floor.updateMatrix();
      this.group.add(floor);
    }
    const rockGeo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (rockGeo) {
      this.myGeos.push(rockGeo);
      const rock = new THREE.Mesh(rockGeo, mats.std({ color: 0x5c5548, roughness: 0.95 }));
      rock.castShadow = false; rock.receiveShadow = true;
      rock.matrixAutoUpdate = false; rock.updateMatrix();
      this.group.add(rock);
    }
    // Cave mouth arch: two pillars + lintel at the entrance.
    const archParts: THREE.BufferGeometry[] = [];
    for (const s of [-1, 1]) {
      const g = new THREE.BoxGeometry(1.1, 5, 1.1).toNonIndexed();
      g.translate(CX + 8 + PERPX * s * 3.4, gy + 2.5, CZ + 8 + PERPZ * s * 3.4);
      archParts.push(g);
    }
    const lintel = new THREE.BoxGeometry(8.4, 1, 1.2).toNonIndexed();
    lintel.rotateY(Math.PI / 4);
    lintel.translate(CX + 8, gy + 5.1, CZ + 8);
    archParts.push(lintel);
    const archGeo = mergeGeometries(archParts, false);
    archParts.forEach((g) => g.dispose());
    if (archGeo) {
      this.myGeos.push(archGeo);
      const arch = new THREE.Mesh(archGeo, mats.std({ color: 0x4a443a, roughness: 0.95 }));
      arch.castShadow = false; arch.matrixAutoUpdate = false; arch.updateMatrix();
      this.group.add(arch);
    }
    // Stalagmites as one inst batch.
    this.coneBatch = inst.batch('cone', 16, { owner: this.group, base: new THREE.Matrix4().makeScale(0.5, 1.6, 0.5) });
    for (let i = 0; i < 16; i++) {
      const [cx, cz] = this.chamber((i % 4) * 12);
      const a = i * 2.39996, r = 3.4 + (i % 3);
      _m.makeTranslation(cx + Math.cos(a) * r, gy + 0.8, cz + Math.sin(a) * r);
      this.coneBatch.setMatrixAt(i, _m);
      this.coneBatch.setColorAt(i, _c.setHex(i % 2 ? 0x6a6252 : 0x55503f));
    }
    props.add(this.group, 'stall', { x: CX + 12, y: gy, z: CZ + 12, rotY: -0.6, text: 'BAT\nSURVEY', color: 0x35a9c9 });
    props.add(this.group, 'lamp', { x: CX + 13, y: gy, z: CZ + 9 });
    props.add(this.group, 'floodlight', { x: CX + 11, y: gy, z: CZ + 14, rotY: 0.8, color: 0x7de8ff });
    props.add(this.group, 'sign', { x: CX + 10, y: gy + 1.6, z: CZ + 13.5, text: 'ECHO\nCAVE', color: 0x35a9c9 });
    props.add(this.group, 'crates', { x: CX + 14, y: gy, z: CZ + 10, rotY: 0.3 });
    // 12 bats: 3 per chamber, one inst batch of a custom bat kind.
    if (!inst.hasKind('echo-bat')) {
      const body = new THREE.SphereGeometry(0.35, 8, 6).toNonIndexed();
      body.scale(1, 0.6, 1.25);
      const w1 = new THREE.BoxGeometry(1.5, 0.06, 0.55).toNonIndexed(); w1.translate(0.75, 0.08, 0);
      const w2 = new THREE.BoxGeometry(1.5, 0.06, 0.55).toNonIndexed(); w2.translate(-0.75, 0.08, 0);
      const bg = mergeGeometries([body, w1, w2], false);
      body.dispose(); w1.dispose(); w2.dispose();
      if (bg) inst.defineKind('echo-bat', bg, mats.std({ color: 0x9aa0b0, roughness: 0.7 }));
    }
    this.batBatch = inst.batch('echo-bat', 12, { owner: this.group });
    this.ringBatch = inst.batch('ring', 12, { owner: this.group, base: new THREE.Matrix4().makeScale(1.7, 1.7, 1.7) });
    this.ringBatch.visible = false;
    for (let i = 0; i < 12; i++) {
      const [cx, cz] = this.chamber((i % 4) * 12);
      this.bats.push({ cx, cz, r: 1.6 + (i % 3) * 0.8, ph: i * 1.31, sp: 0.5 + (i % 4) * 0.16, y: gy + 3.1 + (i % 3) * 0.6, reveal: 0, screamed: false });
      this.batBatch.setColorAt(i, _c.setHex(0x2a2e3a));
    }
    this.pingH = inst.add('ring', { x: CX + 8, y: gy + 0.08, z: CZ + 8, scale: 1, color: 0x7de8ff, owner: this.group });
    this.pingH.setVisible(false);
    this.surveyH = inst.add('orb', { x: CX + 8, y: gy + 1.2, z: CZ + 8, scale: 0.35, color: 0x7de8ff, owner: this.group });
    this.surveyH.setVisible(false);
    // Three bells on posts in the far chamber.
    const [fx, fz] = this.chamber(36);
    const postParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) {
      const bx = fx + PERPX * (i - 1) * 2.4, bz = fz + PERPZ * (i - 1) * 2.4;
      const post = new THREE.CylinderGeometry(0.09, 0.12, 2.6, 8).toNonIndexed();
      post.translate(bx, gy + 1.3, bz);
      postParts.push(post);
      const pivot = new THREE.Group();
      pivot.position.set(bx, gy + 2.5, bz);
      const bellGeo = new THREE.CylinderGeometry(0.18, 0.38, 0.55, 12).toNonIndexed();
      bellGeo.translate(0, -0.35, 0);
      const mat = mats.unique({ color: 0xc78a2e, roughness: 0.35, metalness: 0.85 });
      this.bellMats.push(mat);
      this.myGeos.push(bellGeo);
      const bell = new THREE.Mesh(bellGeo, mat);
      bell.castShadow = false;
      pivot.add(bell);
      this.group.add(pivot);
      this.bells.push(pivot);
    }
    const postGeo = mergeGeometries(postParts, false);
    postParts.forEach((g) => g.dispose());
    if (postGeo) {
      this.myGeos.push(postGeo);
      const posts = new THREE.Mesh(postGeo, mats.look('wood'));
      posts.castShadow = false; posts.matrixAutoUpdate = false; posts.updateMatrix();
      this.group.add(posts);
    }
    // Three researchers by the stall.
    const spots: Array<[number, number]> = [[CX + 13.5, CZ + 11], [CX + 15, CZ + 13.5], [CX + 11.5, CZ + 15.5]];
    for (let i = 0; i < 3; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.17));
      m.object.position.set(spots[i][0], gy, spots[i][1]);
      m.object.rotation.y = Math.atan2(CX + 8 - spots[i][0], CZ + 8 - spots[i][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.researchers.push(m);
    }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 18 || h < 5;
  }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'echo cave entry')) {
      this.game.hud.toast('SHORT ON CASH', `${PAY.petty} dollars to enter`);
    }
    this.running = true;
    this.timeLeft = SESSION;
    this.sx = CX + 8; this.sz = CZ + 8;
    this.pingCd = 0; this.pingAnim = 0; this.wakeT = 0; this.woke = false;
    this.nextBell = 0; this.pings = 0;
    for (const b of this.bats) { b.reveal = 0; b.screamed = false; }
    this.surveyH.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'echo-cave-bats', text: 'Echo Cave Bats' });
    this.game.hud.toast('ECHO CAVE', 'Ping to see bats, slip past, ring the bells');
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.wakeT = 0;
    this.surveyH.setVisible(false);
    this.pingH.setVisible(false);
    this.ringBatch.visible = false;
    this.setHud('');
  }

  busy(): boolean { return this.running; }

  private doPing() {
    if (!this.running || this.pingCd > 0) return;
    this.pingCd = 0.6; this.pingAnim = 1; this.pings++;
    const audio = (this.game as any).audio;
    audio?.play('/assets/audio/kenney-digital-audio/laser4.ogg', { volume: 0.55, rate: 0.85, position: _p.set(this.sx, this.gy + 1.2, this.sz) });
    for (let i = 0; i < this.bats.length; i++) {
      const b = this.bats[i];
      const dx = b.cx + Math.cos(b.ph) * b.r - this.sx, dz = b.cz + Math.sin(b.ph) * b.r - this.sz;
      if (dx * dx + dz * dz < 400) { b.reveal = 3; b.screamed = false; }
    }
    // Pinging near a bell rings it; bells must be rung in order 1, 2, 3.
    const [fx, fz] = this.chamber(36);
    for (let i = 0; i < 3; i++) {
      const bx = fx + PERPX * (i - 1) * 2.4, bz = fz + PERPZ * (i - 1) * 2.4;
      const dx = bx - this.sx, dz = bz - this.sz;
      if (dx * dx + dz * dz < 12.25) {
        this.bellFlash[i] = 1;
        audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, rate: 0.7 + i * 0.18, position: _p.set(bx, this.gy + 2.2, bz) });
        if (i === this.nextBell) {
          this.nextBell++;
          this.game.hud.toast(`BELL ${i + 1} RUNG`, this.nextBell < 3 ? `Bell ${this.nextBell + 1} next` : 'All three bells rung');
          if (this.nextBell >= 3) this.finish();
        } else {
          this.nextBell = 0;
          this.game.hud.toast('WRONG ORDER', 'Bells ring 1, 2, 3 - start again');
        }
        break;
      }
    }
  }

  private finish() {
    const clean = !this.woke;
    const amount = clean ? PAY.score : PAY.job;
    this.game.bus.emit('cash', { amount, reason: clean ? 'echo cave, roost never woken' : 'echo cave bells' });
    this.game.hud.toast(clean ? 'ROOST NEVER WOKEN' : 'BELLS RUNG', `+${amount} dollars`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'echo-cave-bats' });
    this.stop();
  }

  private wakeRoost() {
    this.wakeT = 10; this.woke = true;
    (this.game as any).audio?.play('/assets/audio/kenney-digital-audio/laser3.ogg', { volume: 0.7, rate: 1.5, position: _p.set(this.sx, this.gy + 2, this.sz) });
    this.game.wanted.addHeat(30);
    this.game.bus.emit('crime', { kind: 'echo-cave-screech', heat: 30, position: _p.set(this.sx, this.gy + 1, this.sz) });
    this.game.hud.toast('SCREECH!', 'The roost is awake for 10 s - +30 heat');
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
    // Bats always drift (visible at the Show spot, any hour).
    const spd = this.wakeT > 0 ? 1.9 : 1;
    for (let i = 0; i < this.bats.length; i++) {
      const b = this.bats[i];
      b.ph += d * b.sp * spd;
      const bx = b.cx + Math.cos(b.ph) * b.r, bz = b.cz + Math.sin(b.ph) * b.r;
      const by = b.y + Math.sin(b.ph * 2.3) * 0.25;
      _m.compose(_p.set(bx, by, bz), _q.setFromAxisAngle(_up, -b.ph), _s.set(1, 1, 1));
      this.batBatch.setMatrixAt(i, _m);
      if (b.reveal > 0) {
        b.reveal -= d;
        const lit = b.reveal > 0;
        this.batBatch.setColorAt(i, _c.setHex(lit ? 0x77eeff : 0x2a2e3a));
        _m.makeTranslation(bx, this.gy + 0.08, bz);
        this.ringBatch.setMatrixAt(i, _m);
        this.ringBatch.setColorAt(i, _c.setHex(lit ? 0x77eeff : 0x223344));
      } else if (this.wakeT > 0) {
        this.batBatch.setColorAt(i, _c.setHex(0xff6655));
      } else {
        this.batBatch.setColorAt(i, _c.setHex(0x2a2e3a));
      }
    }
    this.ringBatch.visible = this.bats.some((b) => b.reveal > 0);
    if (dx * dx + dz * dz < 14400) for (const r of this.researchers) r.update(d);
    // Bell flash decay.
    for (let i = 0; i < 3; i++) {
      if (this.bellFlash[i] > 0) {
        this.bellFlash[i] = Math.max(0, this.bellFlash[i] - d * 2.2);
        const bell = this.bells[i];
        if (bell) bell.rotation.z = Math.sin(this.bellFlash[i] * 10) * 0.16 * this.bellFlash[i];
        if (this.bellMats[i]) this.bellMats[i].emissiveIntensity = this.bellFlash[i] * 1.3;
      }
    }
    if (!this.running) {
      if (this.open() && !this.game.player.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - (CX + 8)) ** 2 + (p.z - (CZ + 8)) ** 2 < 64) {
          (this.game as any).interact?.offer({
            id: 'echo-cave-entry', x: CX + 8, y: this.gy + 1, z: CZ + 8, r: 6, priority: 3,
            label: `Enter the cave - ${PAY.petty} dollars`,
            act: () => this.start(),
          });
          this.setHud('ECHO CAVE - ping to see bats, slip past the roost');
        } else this.setHud('');
      } else this.setHud('');
      if (this.open()) this.game.frameBlips.push(this.blip);
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.game.hud.toast('TIME UP', 'The survey ends - the bats settle');
      this.game.bus.emit('mission', { kind: 'fail', id: 'echo-cave-bats' });
      this.stop();
      return;
    }
    this.pingCd -= d;
    if (this.wakeT > 0) this.wakeT -= d;
    // Surveyor light: W/S along the path, A/D sideways (stick included via axis()).
    const fwd = this.game.input.axis('KeyS', 'KeyW');
    const side = this.game.input.axis('KeyA', 'KeyD');
    if (fwd !== 0 || side !== 0) {
      const speed = 4.2 * d;
      let nx = this.sx + (DIRX * fwd + PERPX * side) * speed;
      let nz = this.sz + (DIRZ * fwd + PERPZ * side) * speed;
      const rx = nx - (CX + 8), rz = nz - (CZ + 8);
      let t = rx * DIRX + rz * DIRZ;
      let lat = rx * PERPX + rz * PERPZ;
      t = Math.max(0, Math.min(36, t));
      lat = Math.max(-5, Math.min(5, lat));
      nx = CX + 8 + DIRX * t + PERPX * lat;
      nz = CZ + 8 + DIRZ * t + PERPZ * lat;
      this.sx = nx; this.sz = nz;
    }
    this.surveyH.set(this.sx, this.gy + 1.2 + Math.sin(this.game.time * 3) * 0.08, this.sz);
    this.surveyH.setColor(this.wakeT > 0 ? 0xff6655 : 0x7de8ff);
    // Hold E (or tap the Ping offer) to ping.
    if (this.game.input.down('KeyE')) this.doPing();
    if (!this.game.player.vehicle && !this.game.dead) {
      const p = this.game.player.position;
      (this.game as any).interact?.offer({
        id: 'echo-cave-ping', x: p.x, y: this.gy + 1, z: p.z, r: 10, priority: 4,
        label: 'Ping the cave', act: () => this.doPing(),
      });
    }
    // Ping ripple.
    if (this.pingAnim > 0) {
      this.pingAnim = Math.max(0, this.pingAnim - d * 1.4);
      const sc = 1 + (1 - this.pingAnim) * 14;
      this.pingH.set(this.sx, this.gy + 0.08, this.sz, sc);
      this.pingH.setColor(_c.setHex(this.pingAnim > 0 ? 0x7de8ff : 0x223344));
      this.pingH.setVisible(this.pingAnim > 0);
    }
    // Touching a lit bat screeches and wakes the roost.
    for (const b of this.bats) {
      if (b.reveal <= 0 || b.screamed) continue;
      const bx = b.cx + Math.cos(b.ph) * b.r, bz = b.cz + Math.sin(b.ph) * b.r;
      if ((bx - this.sx) ** 2 + (bz - this.sz) ** 2 < 3.2) {
        b.screamed = true; b.reveal = 0;
        this.wakeRoost();
        break;
      }
    }
    const bellTxt = this.nextBell >= 3 ? '' : ` - bell ${this.nextBell + 1} of 3`;
    this.setHud(`ECHO CAVE - ${this.wakeT > 0 ? `ROOST AWAKE ${Math.ceil(this.wakeT)}s` : 'quiet'}${bellTxt} - ${Math.ceil(this.timeLeft)}s`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, open: this.open(), timeLeft: Math.max(0, Math.ceil(this.timeLeft)), bells: this.nextBell, woke: this.woke, wakeT: Math.max(0, Math.ceil(this.wakeT)), pings: this.pings, bats: this.bats.length };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const m of this.bellMats) m.dispose();
    for (const g of this.myGeos) g.dispose();
    this.batBatch?.dispose();
    this.ringBatch?.dispose();
    this.coneBatch?.dispose();
    this.pingH?.remove();
    this.surveyH?.remove();
    this.hud?.remove();
    delete (this.game as any).echoCaveBats;
  }
}
