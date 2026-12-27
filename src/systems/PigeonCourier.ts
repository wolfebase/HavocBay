import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -233, CZ = -144;
const POST_X = -233, POST_Z = -144; // 13 m off the road centre (-246), 20 m off the cross street (-164)
const NEAR = 300;
const RUN_S = 240, NEED = 4, BIRD_SPEED = 11, CRUISE = 13;
const DROPS: { x: number; z: number }[] = [
  { x: -235, z: -205 }, // west sidewalk, mid-block
  { x: -205, z: -153 }, // north sidewalk, mid-block
  { x: -153, z: -205 }, // east sidewalk, mid-block
  { x: -205, z: -257 }, // south sidewalk, mid-block
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class PigeonCourier implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private shadow: InstHandle | null = null;
  private blip: Blip = { x: POST_X, z: POST_Z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private state: 'idle' | 'flying' | 'waiting' = 'idle';
  private delivered = 0;
  private timeLeft = 0;
  private best = 0;
  // bird flight
  private bx = POST_X;
  private by = 2.2;
  private bz = POST_Z;
  private fx = POST_X;
  private fy = 2.2;
  private fz = POST_Z;
  private tx = POST_X;
  private ty = 1.4;
  private tz = POST_Z;
  private legT = 0;
  private legDur = 1;
  private legLen = 0;
  private perpX = 0;
  private perpZ = 0;
  private flyTime = 0;
  // lose-the-bird (10 Hz)
  private shadowAcc = 0;
  private lose30 = 0;
  private lose60 = 0;
  private penCool = 0;
  private peds: CharacterModel[] = [];
  private bird = new THREE.Group();
  private wingL = new THREE.Group();
  private wingR = new THREE.Group();
  private myGeos: THREE.BufferGeometry[] = [];

  private load() { try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-pigeon-courier') ?? '{}').best) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-pigeon-courier', JSON.stringify({ best: this.best })); } catch { /* private */ } }

  constructor(private game: Game) {
    (game as any).pigeonCourier = this;
    this.load();
    this.group.name = 'pigeon-courier';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.buildBird();
    this.buildPeds();
    this.rings = inst.batch('ring', 3, { owner: this.group });
    this.setRing(0, POST_X, POST_Z, 2, 0xffd23f);
    this.setRing(1, DROPS[0].x, DROPS[0].z, 2.5, 0xff9f1c);
    this.setRing(2, this.bx, this.bz, 1.2, 0x1c1c22);
    this.shadow = inst.add('shadow', { x: this.bx, y: 0.05, z: this.bz, scale: 1, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.finish(false, 'You went down - the letters scattered'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'pigeon', name: 'PIGEON POST', glyph: 'P', bg: '#c0392b',
      rows: () => [
        { t: 'Pigeon Courier', s: this.active ? `${this.delivered}/${NEED} letters - follow the bird` : this.hoursOpen() ? 'Open 10:00-18:00 - on foot' : 'Closed - opens 10:00', c: '#ffd23f' },
        { t: this.active ? 'Delivery running' : 'Release the pigeon', s: `Bank ${PAY.gig} dollars for ${NEED} letters`, act: () => this.start() },
      ],
    });
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }

  private setRing(i: number, x: number, z: number, scale: number, color: number) {
    _m.makeTranslation(x, 0.06, z).scale(new THREE.Vector3(scale, 1, scale));
    this.rings.setMatrixAt(i, _m);
    this.rings.setColorAt(i, _c.setHex(color));
  }

  private build() {
    props.add(this.group, 'stall', { x: POST_X, z: POST_Z, rotY: -Math.PI / 2, text: 'PIGEON POST', color: 0xff9f1c });
    props.add(this.group, 'lamp', { x: POST_X, z: POST_Z - 6 });
    props.add(this.group, 'neon', { x: POST_X, y: 4.2, z: POST_Z + 2.2, rotY: Math.PI, text: 'POST', color: 0xff9f1c });
    props.add(this.group, 'crates', { x: POST_X + 4, z: POST_Z + 5, rotY: 0.3 });
    props.add(this.group, 'cart', { x: POST_X - 1, z: POST_Z + 6, rotY: 0.5 });
    props.add(this.group, 'barrels', { x: POST_X + 4.5, z: POST_Z - 5 });
    for (const d of DROPS) props.add(this.group, 'lamp', { x: d.x, z: d.z });
    // mailbox posts + a perch pole at the post, one merged mesh
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      const col = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = col.r; a[i * 3 + 1] = col.g; a[i * 3 + 2] = col.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      g.translate(x, y, z); parts.push(g);
    };
    box(0.18, 1.15, 0.18, POST_X + 1.2, 0.58, POST_Z + 1.6, 0x6a4a2a);
    box(0.55, 0.4, 0.4, POST_X + 1.2, 1.35, POST_Z + 1.6, 0xff9f1c); // mailbox
    box(0.14, 2.6, 0.14, POST_X - 1.4, 1.3, POST_Z - 1.2, 0x5a5a62); // perch pole
    box(0.7, 0.08, 0.7, POST_X - 1.4, 2.62, POST_Z - 1.2, 0x8a6a40);
    for (const d of DROPS) box(0.5, 0.35, 0.35, d.x + 1.4, 1.1, d.z + 1.4, 0xff9f1c);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private buildBird() {
    const bodyGeo = new THREE.SphereGeometry(0.34, 12, 10);
    bodyGeo.scale(1.25, 0.85, 0.85); this.myGeos.push(bodyGeo);
    const body = new THREE.Mesh(bodyGeo, mats.std({ color: 0x9aa3ad, roughness: 0.9 }));
    body.castShadow = false;
    const headGeo = new THREE.SphereGeometry(0.16, 10, 8); this.myGeos.push(headGeo);
    const head = new THREE.Mesh(headGeo, mats.std({ color: 0x6a7a88, roughness: 0.9 }));
    head.position.set(0.42, 0.14, 0);
    const beakGeo = new THREE.ConeGeometry(0.06, 0.2, 8); beakGeo.rotateZ(-Math.PI / 2); this.myGeos.push(beakGeo);
    const beak = new THREE.Mesh(beakGeo, mats.basic({ color: 0xffb347 }));
    beak.position.set(0.62, 0.12, 0);
    const tailGeo = new THREE.BoxGeometry(0.42, 0.05, 0.22); tailGeo.translate(-0.5, 0.05, 0); this.myGeos.push(tailGeo);
    const tail = new THREE.Mesh(tailGeo, mats.std({ color: 0x5a666f, roughness: 0.9 }));
    const letterGeo = new THREE.BoxGeometry(0.34, 0.04, 0.24); this.myGeos.push(letterGeo);
    const letter = new THREE.Mesh(letterGeo, mats.basic({ color: 0xfff8e0 }));
    letter.position.set(0.02, -0.32, 0);
    const wingGeo = new THREE.BoxGeometry(0.7, 0.04, 0.34); wingGeo.translate(0, 0, 0.42); this.myGeos.push(wingGeo);
    const wingLMesh = new THREE.Mesh(wingGeo, mats.std({ color: 0x7a8792, roughness: 0.9 }));
    this.wingL.add(wingLMesh);
    const wingGeoR = new THREE.BoxGeometry(0.7, 0.04, 0.34); wingGeoR.translate(0, 0, -0.42); this.myGeos.push(wingGeoR);
    const wingRMesh = new THREE.Mesh(wingGeoR, mats.std({ color: 0x7a8792, roughness: 0.9 }));
    this.wingR.add(wingRMesh);
    this.wingL.position.set(0.05, 0.18, 0.12);
    this.wingR.position.set(0.05, 0.18, -0.12);
    this.bird.add(body, head, beak, tail, letter, this.wingL, this.wingR);
    this.bird.position.set(this.bx, this.by, this.bz);
    this.group.add(this.bird);
  }

  private buildPeds() {
    const spots: { x: number; z: number; female: boolean }[] = [
      { x: POST_X - 1.5, z: POST_Z + 2.5, female: false },
      { x: POST_X + 2, z: POST_Z - 3, female: true },
      ...DROPS.map((d, i) => ({ x: d.x - 1.6, z: d.z + 1.2, female: i % 2 === 1 })),
    ];
    spots.forEach((s, i) => {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', s.female, () => 0.2 + i * 0.13));
      m.object.position.set(s.x, 0, s.z);
      m.object.rotation.y = i % 2 ? Math.PI / 2 : -Math.PI / 2;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    });
  }

  private release(to: { x: number; z: number }) {
    this.fx = this.bx; this.fy = this.by; this.fz = this.bz;
    this.tx = to.x; this.ty = 1.4; this.tz = to.z;
    const dx = this.tx - this.fx, dz = this.tz - this.fz;
    this.legLen = Math.hypot(dx, dz);
    this.legDur = Math.max(1.2, this.legLen / BIRD_SPEED);
    this.legT = 0;
    const inv = this.legLen > 0.001 ? 1 / this.legLen : 0;
    this.perpX = -dz * inv * 4; this.perpZ = dx * inv * 4; // gentle arc: shortcut over the block
    this.state = 'flying';
    this.game.hud.toast('PIGEON RELEASED', `Letter ${this.delivered + 1}/${NEED} - follow its shadow, cut corners on foot`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.4, position: new THREE.Vector3(this.fx, 2, this.fz) });
  }

  private start() {
    if (this.active || !this.hoursOpen() || this.game.dead || this.game.player.vehicle) return;
    this.active = true; this.delivered = 0; this.timeLeft = RUN_S;
    this.lose30 = 0; this.lose60 = 0; this.penCool = 0;
    this.bx = POST_X - 1.4; this.by = 2.7; this.bz = POST_Z - 1.2; // on the perch
    this.release(DROPS[0]);
    this.game.bus.emit('mission', { kind: 'start', id: 'pigeon-courier', text: 'Follow the pigeon to 4 letter drops' });
  }

  private deliver() {
    this.delivered++;
    this.game.hud.toast(`LETTER DELIVERED ${this.delivered}/${NEED}`, this.delivered >= NEED ? 'All letters home - banking...' : 'Next pigeon released - keep up!');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.bx, 1, this.bz) });
    if (this.delivered >= NEED) { this.finish(true, `${NEED} letters delivered - banked ${PAY.gig} dollars`); return; }
    this.bx = this.tx; this.by = 1.4; this.bz = this.tz;
    this.release(DROPS[this.delivered]);
  }

  private finish(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.state = 'idle'; this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'pigeon-courier' });
    this.game.hud.toast(ok ? 'PIGEON COURIER DONE' : 'PIGEON COURIER FAILED', why);
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'pigeon courier' });
      if (this.delivered > this.best) { this.best = this.delivered; this.save(); }
    }
    this.bx = POST_X - 1.4; this.by = 2.7; this.bz = POST_Z - 1.2;
    this.setRing(1, DROPS[0].x, DROPS[0].z, 2.5, 0xff9f1c);
  }

  busy() { return this.active; }

  private stepBird(d: number) {
    this.flyTime += d;
    if (this.state === 'flying') {
      this.legT += d / this.legDur;
      const t = Math.min(1, this.legT);
      const arc = Math.sin(Math.PI * t);
      this.bx = this.fx + (this.tx - this.fx) * t + this.perpX * arc;
      this.bz = this.fz + (this.tz - this.fz) * t + this.perpZ * arc;
      this.by = 1.4 + (CRUISE - 1.4) * Math.pow(Math.sin(Math.PI * Math.min(1, t * 1.05)), 0.8);
      const dx = this.tx - this.fx, dz = this.tz - this.fz;
      this.bird.rotation.y = Math.atan2(-dz, dx);
      this.bird.rotation.z = Math.sin(Math.PI * t) * 0.25;
      const flap = 0.3 + Math.sin(this.flyTime * 18) * 0.75;
      this.wingL.rotation.x = flap; this.wingR.rotation.x = -flap;
      if (t >= 1) { this.state = 'waiting'; this.bx = this.tx; this.by = 1.4; this.bz = this.tz; }
    } else if (this.state === 'waiting') {
      // bob above the drop, easy to spot and easy to reach
      this.by = 1.5 + Math.sin(this.flyTime * 2.2) * 0.25;
      this.bird.rotation.z = Math.sin(this.flyTime * 2.2) * 0.08;
      const flap = 0.25 + Math.sin(this.flyTime * 12) * 0.4;
      this.wingL.rotation.x = flap; this.wingR.rotation.x = -flap;
    } else {
      this.bird.rotation.z = 0;
      this.wingL.rotation.x = 0.15; this.wingR.rotation.x = -0.15;
    }
    this.bird.position.set(this.bx, this.by, this.bz);
    // shadow patch + ring under the bird: the thing you follow, not a blip
    if (this.shadow) this.shadow.set(this.bx, 0.05, this.bz, 0.9 + this.by * 0.06);
    this.setRing(2, this.bx, this.bz, 1.1 + this.by * 0.04, 0xffd23f);
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const nearPost = Math.hypot(p.x - POST_X, p.z - POST_Z) < 6;

    if (!this.active) {
      if (this.hoursOpen() && !this.game.player.vehicle && !this.game.dead && nearPost) {
        (this.game as any).interact?.offer({
          id: 'pigeon-courier-start', x: POST_X, y: 1, z: POST_Z, r: 6, priority: 4,
          label: `Release the pigeon - ${NEED} letters, ${RUN_S / 60} minutes - bank ${PAY.gig} dollars`,
          act: () => this.start(),
        });
        this.setHud(`PIGEON POST - release the bird and follow its shadow - best ${this.best}/${NEED} - 10:00-18:00`);
      } else this.setHud('');
      this.stepBird(d);
      if (cam.distanceToSquared(p) < 120 * 120) for (const m of this.peds) m.update(dt);
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the post office closed its books'); return; }
    this.blip.x = this.tx; this.blip.z = this.tz;
    this.game.frameBlips.push(this.blip);

    const drop = DROPS[this.delivered];
    this.setRing(1, drop.x, drop.z, 2.5 + Math.sin(this.flyTime * 5) * 0.5, this.state === 'waiting' ? 0x3cdc5a : 0xff9f1c);
    this.stepBird(d);

    // delivery: be at the drop (or under the bird) when it settles
    const dpdx = p.x - this.tx, dpdz = p.z - this.tz;
    const bpdx = p.x - this.bx, bpdz = p.z - this.bz;
    if (this.state === 'waiting' && (dpdx * dpdx + dpdz * dpdz < 4.5 * 4.5 || bpdx * bpdx + bpdz * bpdz < 4 * 4)) { this.deliver(); return; }
    if (this.state === 'flying' && this.by < 4 && dpdx * dpdx + dpdz * dpdz < 3.5 * 3.5) { this.deliver(); return; }

    // lose-the-bird checks, 10 Hz only while a delivery is live
    this.penCool -= d;
    this.shadowAcc += d;
    if (this.shadowAcc >= 0.1) {
      this.shadowAcc = 0;
      const bdx = p.x - this.bx, bdz = p.z - this.bz;
      const dist = Math.hypot(bdx, bdz);
      if (dist > 60) this.lose60 += 0.1; else this.lose60 = 0;
      if (dist > 30) this.lose30 += 0.1; else this.lose30 = 0;
      if (this.penCool <= 0 && this.lose60 > 1) {
        this.timeLeft -= 10; this.penCool = 6; this.lose60 = 0; this.lose30 = 0;
        this.game.hud.toast('PIGEON LOST - OVER 60 M', '-10 seconds - the bird cuts over roofs, cut corners on foot');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 });
      } else if (this.penCool <= 0 && this.lose30 > 2) {
        this.timeLeft -= 10; this.penCool = 6; this.lose30 = 0;
        this.game.hud.toast('PIGEON TOO FAR - OVER 30 M', '-10 seconds - stay close to its shadow');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 });
      }
    }

    if (cam.distanceToSquared(p) < 120 * 120) for (const m of this.peds) m.update(dt);
    const birdDist = Math.round(Math.hypot(p.x - this.bx, p.z - this.bz));
    this.setHud(`${this.state === 'waiting' ? 'BIRD DOWN - DELIVER!' : 'FOLLOW THE SHADOW'} ${this.delivered}/${NEED} - ${birdDist} m to bird - ${Math.ceil(this.timeLeft)}s left`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, state: this.state, delivered: this.delivered, timeLeft: Math.round(this.timeLeft), bird: { x: Math.round(this.bx * 10) / 10, y: Math.round(this.by * 10) / 10, z: Math.round(this.bz * 10) / 10 }, best: this.best };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.rings.dispose(); } catch { /* already gone */ }
    this.shadow?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.hud?.remove();
    delete (this.game as any).pigeonCourier;
  }
}
