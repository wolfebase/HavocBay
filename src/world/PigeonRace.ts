/**
 * S674 - Pigeon Post Race. At the racing loft (-369, 41) pay PAY.petty to
 * release three pigeons to a blipped coop 300 m east (-69, 41). They drop
 * mail and fly home; hold to feed each one back at the loft. First fed pays
 * PAY.job, all three fed pays PAY.gig, all inside 3 minutes. A hawk swoops
 * once mid-race: hold to shoo it or lose the trailing pigeon. Own birds
 * (game.pigeonPost has no carrier API, only a private single-bird flight),
 * one keeper ped, one blip. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const LOFT = { x: -369, z: 41 };
const COOP = { x: -69, z: 41 }; // 300 m east
const RACE_TIME = 180;
const HAWK_AT = 32; // race seconds when the hawk first swoops
const HAWK_WINDOW = 13;
const BIRD_COLS = [0x8a8f96, 0x6b7a8f, 0xa89a7a];
const NEAR = 600;

type BirdState = 'idle' | 'out' | 'coop' | 'back' | 'home' | 'fed' | 'lost';

interface Bird {
  state: BirdState;
  group: THREE.Group;
  wingL: THREE.Mesh;
  wingR: THREE.Mesh;
  t: number; // seconds into current leg
  dur: number;
  ax: number; ay: number; az: number; // leg start
  cx: number; cy: number; cz: number; // bezier control
  bx: number; by: number; bz: number; // leg end
  delay: number; // stagger at release
}

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}

export class PigeonRace implements System {
  static anchor = { x: LOFT.x, z: LOFT.z, r: 60 };
  private group = new THREE.Group();
  private birds: Bird[] = [];
  private hawk = new THREE.Group();
  private hawkWingL!: THREE.Mesh;
  private hawkWingR!: THREE.Mesh;
  private keeper: CharacterModel | null = null;
  private loftRing!: InstHandle;
  private coopRing!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: COOP.x, z: COOP.z, color: '#ffd23e', size: 10 };
  private racing = false;
  private raceT = 0;
  private fed = 0;
  private hawkState: 'idle' | 'swoop' | 'done' = 'idle';
  private hawkT = 0;
  private hawkX = 0; private hawkZ = 0;
  private loftY = 0; private coopY = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).pigeonRace = this;
    this.loftY = this.groundY(LOFT.x, LOFT.z);
    this.coopY = this.groundY(COOP.x, COOP.z);
    this.group.name = 'pigeon-race';
    game.gfx.scene.add(this.group);
    this.buildSites();
    for (let i = 0; i < 3; i++) this.birds.push(this.buildBird(BIRD_COLS[i]));
    this.buildHawk();
    this.buildKeeper();
    this.loftRing = inst.add('ring', { x: LOFT.x, y: this.loftY + 0.08, z: LOFT.z, scale: 3.6, color: 0xffd23e, owner: this.group });
    this.coopRing = inst.add('ring', { x: COOP.x, y: this.coopY + 0.08, z: COOP.z, scale: 3.6, color: 0x3cdc5a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9b8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endRace(false); });
  }

  busy(): boolean { return this.racing; }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  private buildSites() {
    const parts: THREE.BufferGeometry[] = [];
    const build = (x: number, z: number, y: number, roof: number, accent: number) => {
      for (const [px, pz] of [[-1.8, -1.2], [1.8, -1.2], [-1.8, 1.2], [1.8, 1.2]] as const)
        part(parts, new THREE.BoxGeometry(0.16, 2.4, 0.16), 0x4a3620, x + px, y + 1.2, z + pz);
      part(parts, new THREE.BoxGeometry(4.8, 0.16, 3.2), 0x7a5a38, x, y + 2.5, z);
      part(parts, new THREE.BoxGeometry(5.0, 0.08, 3.4), roof, x, y + 2.64, z);
      for (let i = 0; i < 3; i++) part(parts, new THREE.BoxGeometry(1.35, 0.9, 1.1), i % 2 ? 0xb09a68 : 0x7a5a38, x - 1.4 + i * 1.4, y + 1.05, z - 0.9);
      part(parts, new THREE.BoxGeometry(3.4, 0.12, 0.28), 0x4a3620, x, y + 1.7, z + 1.1);
      part(parts, new THREE.CylinderGeometry(0.4, 0.5, 0.2, 8), accent, x + 1.2, y + 0.1, z + 1.2);
      part(parts, new THREE.BoxGeometry(0.6, 0.6, 0.6), 0x2f6f6a, x - 1.5, y + 0.3, z + 1.2);
      part(parts, new THREE.BoxGeometry(1.8, 1.1, 0.12), 0xc9a24a, x, y + 3.4, z);
      part(parts, new THREE.BoxGeometry(1.5, 0.85, 0.06), 0xffe9b0, x, y + 3.4, z + 0.08);
    };
    build(LOFT.x, LOFT.z, this.loftY, 0x9a4a2e, 0xc9a24a);
    build(COOP.x, COOP.z, this.coopY, 0x2f6f6a, 0x3cdc5a);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildBird(color: number): Bird {
    const group = new THREE.Group();
    const body = tint(flat(new THREE.BoxGeometry(0.24, 0.13, 0.58)), color);
    const head = tint(flat(new THREE.SphereGeometry(0.1, 8, 6).translate(0, 0.05, 0.33)), 0xe8e8e6);
    const tail = tint(flat(new THREE.BoxGeometry(0.32, 0.03, 0.3).translate(0, 0.02, -0.44)), 0x3c4046);
    const beak = tint(flat(new THREE.ConeGeometry(0.035, 0.11, 6).rotateX(Math.PI / 2).translate(0, 0.05, 0.47)), 0xc9a24a);
    const geo = mergeGeometries([body, head, tail, beak], false);
    if (geo) { const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6 })); m.castShadow = false; group.add(m); }
    const wingMat = mats.std({ color: 0xa8adb4, roughness: 0.7 });
    const wingR = new THREE.Mesh(flat(new THREE.BoxGeometry(0.62, 0.03, 0.26).translate(0.31, 0, 0)), wingMat);
    const wingL = new THREE.Mesh(flat(new THREE.BoxGeometry(0.62, 0.03, 0.26).translate(-0.31, 0, 0)), wingMat);
    wingR.position.x = 0.1; wingL.position.x = -0.1;
    wingR.castShadow = wingL.castShadow = false;
    group.add(wingR, wingL);
    group.scale.setScalar(1.5);
    group.visible = false;
    group.position.set(LOFT.x, this.loftY + 1.6, LOFT.z);
    this.group.add(group);
    return { state: 'idle', group, wingL, wingR, t: 0, dur: 22, ax: 0, ay: 0, az: 0, cx: 0, cy: 0, cz: 0, bx: 0, by: 0, bz: 0, delay: 0 };
  }

  private buildHawk() {
    const body = tint(flat(new THREE.BoxGeometry(0.5, 0.24, 1.2)), 0x6b4a2f);
    const head = tint(flat(new THREE.SphereGeometry(0.2, 8, 6).translate(0, 0.12, 0.7)), 0xe8e8e6);
    const tail = tint(flat(new THREE.BoxGeometry(0.6, 0.05, 0.6).translate(0, 0.04, -0.9)), 0x3c2e1e);
    const geo = mergeGeometries([body, head, tail], false);
    if (geo) { const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 })); m.castShadow = false; this.hawk.add(m); }
    const wingMat = mats.std({ color: 0x7a5a38, roughness: 0.7 });
    this.hawkWingR = new THREE.Mesh(flat(new THREE.BoxGeometry(1.5, 0.05, 0.55).translate(0.75, 0, 0)), wingMat);
    this.hawkWingL = new THREE.Mesh(flat(new THREE.BoxGeometry(1.5, 0.05, 0.55).translate(-0.75, 0, 0)), wingMat);
    this.hawkWingR.position.x = 0.2; this.hawkWingL.position.x = -0.2;
    this.hawkWingR.castShadow = this.hawkWingL.castShadow = false;
    this.hawk.add(this.hawkWingR, this.hawkWingL);
    this.hawk.visible = false;
    this.hawk.name = 'pigeon-race-hawk';
    this.group.add(this.hawk);
  }

  private buildKeeper() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.31));
      m.object.position.set(LOFT.x + 3, this.loftY, LOFT.z + 2.5);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.keeper = m;
    } catch { this.keeper = null; }
  }

  private setLeg(b: Bird, from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }, dur: number) {
    b.ax = from.x; b.ay = from.y; b.az = from.z;
    b.bx = to.x; b.by = to.y; b.bz = to.z;
    b.cx = (from.x + to.x) / 2; b.cy = Math.max(from.y, to.y) + 24; b.cz = (from.z + to.z) / 2;
    b.t = 0; b.dur = dur;
  }

  private startRace() {
    if (this.racing || this.game.dead || this.game.player.vehicle) return;
    if ((this.game as any).pigeonPost?.busy?.() === true) { this.game.hud.toast('PIGEON POST BUSY', 'A letter bird is already out'); return; }
    if (this.game.player.cash < PAY.petty) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to enter the race`); return; }
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'pigeon race entry' });
    this.racing = true; this.raceT = 0; this.fed = 0;
    this.hawkState = 'idle'; this.hawkT = 0; this.hawk.visible = false;
    this.birds.forEach((b, i) => {
      b.state = 'out'; b.delay = i * 1.4; b.group.visible = true;
      this.setLeg(b, { x: LOFT.x, y: this.loftY + 1.6, z: LOFT.z }, { x: COOP.x, y: this.coopY + 1.6, z: COOP.z + (i - 1) * 2 }, 21 + i * 1.5);
      b.group.position.set(LOFT.x, this.loftY + 1.6, LOFT.z);
    });
    this.game.bus.emit('mission', { kind: 'start', id: 'pigeon-race', text: 'Pigeon race: feed all three home' });
    this.game.hud.toast('PIGEON RACE!', 'Three birds to the coop - feed them home');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(LOFT.x, 2, LOFT.z) });
  }

  private moveBird(b: Bird, dt: number) {
    if (b.delay > 0) { b.delay -= dt; return; }
    b.t += dt;
    const f = Math.min(1, b.t / b.dur);
    const u = 1 - f;
    const x = u * u * b.ax + 2 * u * f * b.cx + f * f * b.bx;
    const y = u * u * b.ay + 2 * u * f * b.cy + f * f * b.by;
    const z = u * u * b.az + 2 * u * f * b.cz + f * f * b.bz;
    b.group.position.set(x, y + Math.sin(this.game.time * 9 + b.ax) * 0.3, z);
    b.group.rotation.set(0, Math.atan2(b.bx - b.ax, b.bz - b.az), Math.sin(this.game.time * 9) * 0.08);
    const flap = Math.sin(this.game.time * 14 + b.ax * 0.1) * 0.95;
    b.wingR.rotation.z = flap; b.wingL.rotation.z = -flap;
    if (f >= 1) {
      if (b.state === 'out') { b.state = 'coop'; b.t = 0; b.dur = 3.5; }
      else if (b.state === 'back') {
        b.state = 'home'; b.group.position.set(LOFT.x, this.loftY + 1.2, LOFT.z);
        this.game.hud.toast('PIGEON HOME', 'Feed it at the loft');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(LOFT.x, 2, LOFT.z) });
      }
    }
  }

  private feed() {
    const b = this.birds.find((v) => v.state === 'home');
    if (!b || !this.racing) return;
    b.state = 'fed'; b.group.visible = false;
    this.fed++;
    if (this.fed === 1) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'pigeon race first home' });
      this.game.hud.toast('FIRST HOME!', `+${PAY.job} dollars - feed the rest`);
    }
    const alive = this.birds.filter((v) => v.state !== 'lost').length;
    if (this.fed >= 3) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'pigeon race all three home' });
      this.game.hud.toast('ALL THREE HOME!', `+${PAY.gig} dollars - feathered champion`);
      this.endRace(true);
    } else if (this.fed >= alive && alive < 3) {
      this.game.hud.toast('RACE OVER', 'The hawk took one - the rest are home');
      this.endRace(false);
    } else {
      this.game.hud.toast('FED', `${this.fed} of 3 home`);
    }
  }

  private shooHawk() {
    if (this.hawkState !== 'swoop') return;
    this.hawkState = 'done';
    this.game.hud.toast('HAWK SHOOED!', 'The flock is safe');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
  }

  private losePigeon() {
    let target: Bird | null = null;
    for (const b of this.birds) if ((b.state === 'out' || b.state === 'back') && (!target || b.t < target.t)) target = b;
    if (!target) target = this.birds.find((b) => b.state === 'coop') ?? null;
    if (!target) return;
    target.state = 'lost'; target.group.visible = false;
    this.game.hud.toast('HAWK STRIKES', 'A pigeon is gone');
  }

  private endRace(pass: boolean) {
    if (!this.racing) return;
    this.racing = false; this.hawkState = 'idle'; this.hawk.visible = false;
    for (const b of this.birds) { if (b.state !== 'fed') { b.state = 'idle'; b.group.visible = false; } }
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'pigeon-race' });
    if (!pass) this.game.hud.toast('RACE OVER', this.fed > 0 ? `${this.fed} of 3 fed home` : 'No pigeons fed home');
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camLoft = Math.hypot(cam.x - LOFT.x, cam.z - LOFT.z);
    if (camLoft > NEAR && !this.racing) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = camLoft < NEAR || this.racing;
    if (camLoft < 120 && this.keeper) this.keeper.update(dt);
    const p = this.game.player.position;
    const interact = (this.game as any).interact;

    if (!this.racing) {
      if (!this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - LOFT.x, p.z - LOFT.z) < 5.5 && interact?.offer) {
        interact.offer({
          id: 'pigeon-race-start', x: LOFT.x, y: this.loftY + 1.2, z: LOFT.z, r: 5.5, priority: 4,
          label: `Pigeon race - ${PAY.petty} dollars, first home ${PAY.job}, all three ${PAY.gig}`,
          act: () => this.startRace(),
        });
      }
      if (Math.hypot(p.x - LOFT.x, p.z - LOFT.z) < 150) { this.blip.x = LOFT.x; this.blip.z = LOFT.z; this.game.frameBlips.push(this.blip); }
      this.loftRing.set(LOFT.x, this.loftY + 0.08, LOFT.z, 3.6 + Math.sin(this.game.time * 2) * 0.3);
      return;
    }

    // racing
    this.raceT += dt;
    this.blip.x = COOP.x; this.blip.z = COOP.z;
    this.game.frameBlips.push(this.blip);
    this.coopRing.set(COOP.x, this.coopY + 0.08, COOP.z, 3.6 + Math.sin(this.game.time * 4) * 0.4);

    for (const b of this.birds) {
      if (b.state === 'out' || b.state === 'back') this.moveBird(b, dt);
      else if (b.state === 'coop') {
        b.t += dt;
        b.group.position.set(b.bx, b.by + Math.sin(this.game.time * 3) * 0.1, b.bz);
        if (b.t >= b.dur) {
          b.state = 'back';
          this.setLeg(b, { x: COOP.x, y: this.coopY + 1.6, z: COOP.z }, { x: LOFT.x, y: this.loftY + 1.6, z: LOFT.z }, 20 + Math.random() * 3);
        }
      }
    }

    if (this.hawkState === 'idle' && this.raceT >= HAWK_AT) {
      this.hawkState = 'swoop'; this.hawkT = 0; this.hawk.visible = true;
      this.hawkX = COOP.x; this.hawkZ = COOP.z;
      this.game.hud.toast('HAWK INBOUND', 'Shoo it before it takes a pigeon');
    } else if (this.hawkState === 'swoop') {
      this.hawkT += dt;
      const f = Math.min(1, this.hawkT / HAWK_WINDOW);
      this.hawkX = COOP.x + (LOFT.x - COOP.x) * f;
      this.hawkZ = COOP.z + Math.sin(f * 6) * 8;
      const y = 30 - 24 * f;
      this.hawk.position.set(this.hawkX, y, this.hawkZ);
      this.hawk.rotation.set(0, Math.atan2(LOFT.x - COOP.x, 0), Math.sin(this.game.time * 10) * 0.1);
      const flap = Math.sin(this.game.time * 11) * 0.8;
      this.hawkWingR.rotation.z = flap; this.hawkWingL.rotation.z = -flap;
      if (Math.hypot(p.x - this.hawkX, p.z - this.hawkZ) < 32 && !this.game.dead && !this.game.player.vehicle && interact?.offer) {
        interact.offer({
          id: 'pigeon-race-shoo', x: this.hawkX, y: y, z: this.hawkZ, r: 32, priority: 5, hold: 1,
          label: 'Shoo the hawk', act: () => this.shooHawk(),
        });
      }
      if (this.hawkT >= HAWK_WINDOW) { this.hawkState = 'done'; this.hawk.visible = false; this.losePigeon(); }
    } else if (this.hawkState === 'done' && this.hawk.visible) {
      this.hawk.position.y += 12 * dt; this.hawk.position.z -= 10 * dt;
      if (this.hawk.position.y > 60) this.hawk.visible = false;
    }

    const home = this.birds.filter((b) => b.state === 'home').length;
    if (home > 0 && !this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - LOFT.x, p.z - LOFT.z) < 5.5 && interact?.offer) {
      interact.offer({
        id: 'pigeon-race-feed', x: LOFT.x, y: this.loftY + 1.2, z: LOFT.z, r: 5.5, priority: 5, hold: 1,
        label: `Feed a pigeon (${this.fed}/3 fed, ${home} waiting)`, act: () => this.feed(),
      });
    }
    this.setHud(`PIGEON RACE  ${Math.max(0, Math.ceil(RACE_TIME - this.raceT))}s  ·  fed ${this.fed}/3  ·  home ${home}  ·  hawk ${this.hawkState === 'swoop' ? 'SHOO IT' : this.hawkState === 'done' ? 'gone' : 'watching'}`);
    if (this.raceT >= RACE_TIME) this.endRace(this.fed >= 3);
  }

  debug() {
    return {
      active: this.racing, visible: this.group.visible,
      fed: this.fed,
      home: this.birds.filter((b) => b.state === 'home').length,
      hawk: this.hawkState,
      timeLeft: this.racing ? Math.max(0, Math.ceil(RACE_TIME - this.raceT)) : 0,
    };
  }

  dispose() {
    this.disposed = true;
    this.racing = false;
    if (this.keeper) this.group.remove(this.keeper.object);
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.loftRing.remove(); this.coopRing.remove();
    this.hud?.remove();
    delete (this.game as any).pigeonRace;
  }
}
