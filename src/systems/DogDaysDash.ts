/**
 * S1713 Dog Days Dash - outrun a dog that learns.
 * 10:00-17:00 on the open field at (200, -720), south of the Bayline Ring. Start a 4-minute dash from the
 * DOG stall and feed 5 blipped bowls while a procedural dog chases you on foot.
 * The dog LEARNS: every sharp turn you make is copied into its steering for 3 s,
 * and every double-back (heading reversal) makes it permanently faster this dash.
 * Feeding a bowl while the dog is close pays PAY.job (far: PAY.petty); all 5 pay
 * a PAY.gig bonus. The dog catching you costs 10 s. City pedestrians are probed
 * first in debug(); the guarantee is a local dog mesh built from mats (R1/R2).
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { dress, type Herd } from '../render/AnimalKit';

const CX = 200, CZ = -720;              // open field, 14 m south of the Bayline Ring road
const NEAR = 300;
const OPEN_H = 10, CLOSE_H = 17;
const DASH_S = 240, CATCH_R = 1.7, CLOSE_R = 12, FEED_R = 3.5;
const BOWLS: { x: number; z: number }[] = [
  { x: 173, z: -717 }, { x: 182, z: -711 }, { x: 200, z: -709 },
  { x: 218, z: -711 }, { x: 227, z: -717 },
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class DogDaysDash implements System {
  private realHerd: Herd | null = null; // real animals, see docs/COOKBOOK.md R24
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private dog = new THREE.Group();
  private legs: THREE.Mesh[] = [];
  private tail: THREE.Mesh | null = null;
  private bowls: InstBatch | null = null;
  private startRing: InstHandle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private peds: CharacterModel[] = [];
  private disposed = false;

  private active = false;
  private left = 0;
  private fed: boolean[] = [false, false, false, false, false];
  private fedCount = 0;
  private dogX = CX + 2; private dogZ = CZ + 2; private dogYaw = Math.PI;
  private speedLevel = 0; private bias = 0; private biasT = 0;
  private catchCd = 0; private walkT = 0;
  private px = 0; private pz = 0; private pvx = 0; private pvz = 0; private havePrev = false;
  private headNow = 0; private headPrev = 0; private learnAcc = 0; private haveHead = false;
  private dashes = 0; private wins = 0; private fails = 0;

  constructor(private game: Game) {
    (game as any).dogDaysDash = this;
    this.group.name = 'dog-days-dash';
    game.gfx.scene.add(this.group);
    this.buildPlaza();
    this.buildDog();
    this.buildBowls();
    this.buildPeds();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'dog-days-dash', name: 'DOG DASH', glyph: 'D', bg: '#b06a2a',
        rows: () => [
          { t: 'Dog Days Dash', s: this.active ? `${this.fedCount}/5 bowls - ${Math.ceil(this.left)} s - dog speed +${this.speedLevel}` : `${OPEN_H}:00-${CLOSE_H}:00 at (200, -720) - close feed ${PAY.job} dollars, all 5 bonus ${PAY.gig} dollars`, c: '#ffd23f' },
          { t: this.active ? 'Feed the blipped bowl' : 'Start the dash', s: this.active ? 'The dog copies your turns - double-backs make it faster' : 'On foot, near the DOG stall', act: () => { if (!this.disposed && !this.active) this.start(); } },
        ],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  busy(): boolean { return this.active; }

  debug() {
    const peds = (this.game as any).pedestrians?.peds;
    const p = this.game.player.position;
    return {
      active: this.active, visible: this.group.visible, fed: this.fedCount, left: Math.ceil(this.left),
      speedLevel: this.speedLevel, dogDist: Math.round(Math.hypot(p.x - this.dogX, p.z - this.dogZ)),
      open: this.hoursOpen(), dashes: this.dashes, wins: this.wins, fails: this.fails,
      localPeds: this.peds.length, pedestrians: Array.isArray(peds) ? peds.length : -1,
    };
  }

  start() {
    if (this.disposed || this.active) return;
    this.fed = [false, false, false, false, false];
    this.fedCount = 0; this.left = DASH_S; this.speedLevel = 0;
    this.bias = 0; this.biasT = 0; this.catchCd = 0; this.haveHead = false; this.learnAcc = 0;
    this.dogX = CX + 3; this.dogZ = CZ + 2; this.dogYaw = Math.PI;
    const p = this.game.player.position;
    this.px = p.x; this.pz = p.z; this.pvx = 0; this.pvz = 0; this.havePrev = true;
    this.active = true; this.dashes++;
    if (this.bowls) for (let i = 0; i < 5; i++) { this.placeBowl(i); this.bowls.setColorAt(i, _c.setHex(0xffd23f)); }
    this.game.bus.emit('mission', { kind: 'start', id: 'dog-days-dash', text: 'Feed 5 bowls - the dog learns your turns' });
    this.game.hud.toast('DOG DAYS DASH', 'Feed the 5 blipped bowls. Double-backs make the dog faster!');
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }
  stop() { this.end(false, 'Dash called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0;
  }

  private buildPlaza() {
    props.add(this.group, 'stall', { x: CX, y: this.ground(CX, CZ), z: CZ, text: 'DOG TREATS', color: 0xd8a03a });
    props.add(this.group, 'neon', { x: CX, y: this.ground(CX, CZ - 4.5) + 4.2, z: CZ - 4.5, text: 'DOG', color: 0xffb23a });
    props.add(this.group, 'lamp', { x: CX - 12, y: this.ground(CX - 12, CZ - 3), z: CZ - 3 });
    props.add(this.group, 'lamp', { x: CX + 12, y: this.ground(CX + 12, CZ - 3), z: CZ - 3 });
    props.add(this.group, 'crates', { x: CX - 10, y: this.ground(CX - 10, CZ + 4), z: CZ + 4, rotY: -0.3, color: 0x8a5a3a });
    props.add(this.group, 'cones', { x: CX + 5, y: this.ground(CX + 5, CZ + 4), z: CZ + 4, rotY: 0.4, color: 0xff7a2a });
    this.startRing = inst.add('ring', { x: CX, y: this.ground(CX, CZ) + 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
  }

  private box(w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number): THREE.Mesh {
    const g = new THREE.BoxGeometry(w, h, d); this.myGeos.push(g);
    const m = new THREE.Mesh(g, mat);
    m.position.set(x, y, z); m.castShadow = false; m.receiveShadow = true;
    return m;
  }

  private buildDog() {
    const fur = mats.std({ color: 0xc98d4e, roughness: 0.9 });
    const dark = mats.std({ color: 0x8a5a2e, roughness: 0.9 });
    const nose = mats.basic({ color: 0x1a1210 });
    this.dog.add(this.box(0.5, 0.42, 1.1, fur, 0, 0.55, 0));                       // body
    this.dog.add(this.box(0.5, 0.2, 1.1, dark, 0, 0.36, 0));                      // belly shade
    this.dog.add(this.box(0.38, 0.36, 0.42, fur, 0, 0.78, 0.68));                // head
    this.dog.add(this.box(0.16, 0.12, 0.12, nose, 0, 0.74, 0.92));                // snout
    this.dog.add(this.box(0.12, 0.22, 0.06, dark, -0.16, 1.02, 0.62));           // ears
    this.dog.add(this.box(0.12, 0.22, 0.06, dark, 0.16, 1.02, 0.62));
    this.tail = this.box(0.1, 0.1, 0.5, dark, 0, 0.68, -0.72); this.tail.rotation.x = 0.5;
    this.dog.add(this.tail);
    for (const [lx, lz] of [[-0.18, 0.42], [0.18, 0.42], [-0.18, -0.42], [0.18, -0.42]] as const) {
      const leg = this.box(0.13, 0.48, 0.13, dark, lx, 0.24, lz);
      this.dog.add(leg); this.legs.push(leg);
    }
    this.dog.position.set(this.dogX, this.ground(this.dogX, this.dogZ), this.dogZ);
    this.group.add(this.dog);
    this.realHerd = dress([this.dog], 'dog', { trial: true, owner: this.group });
  }

  private buildBowls() {
    this.bowls = inst.batch('disc', 5, { owner: this.group, base: _m.clone().makeScale(0.65, 1, 0.65), color: 0xffd23f });
    for (let i = 0; i < 5; i++) { this.placeBowl(i); this.bowls.setColorAt(i, _c.setHex(0xffd23f)); }
  }
  private placeBowl(i: number) {
    const b = BOWLS[i]; if (!b || !this.bowls) return;
    _m.makeTranslation(b.x, this.ground(b.x, b.z) + 0.06, b.z);
    this.bowls.setMatrixAt(i, _m);
  }

  private buildPeds() {
    for (let i = 0; i < 4; i++) {
      try {
        const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.13));
        m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
        m.object.position.set(CX - 14 + i * 9, this.ground(CX - 14 + i * 9, CZ + 7), CZ + 7);
        m.object.rotation.y = Math.PI;
        this.group.add(m.object);
        this.peds.push(m);
      } catch { /* plaza still reads without bystanders */ }
    }
  }

  private sound(path: string, vol = 0.5) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, this.ground(CX, CZ) + 1, CZ) }); } catch { /* optional */ }
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.left = 0; this.bias = 0; this.biasT = 0;
    this.setHud('');
    if (ok) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'dog days dash all bowls' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'dog-days-dash' });
      this.game.hud.toast('ALL 5 BOWLS FED', `+${PAY.gig} dollars bonus - the dog is full and friendly`);
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.55);
    } else {
      this.fails++;
      this.game.bus.emit('mission', { kind: 'fail', id: 'dog-days-dash' });
      this.game.hud.toast('DASH OVER', why);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
    }
  }

  private feedBowl(i: number) {
    if (!this.active || this.fed[i]) return;
    const p = this.game.player.position;
    if ((p.x - BOWLS[i].x) ** 2 + (p.z - BOWLS[i].z) ** 2 > FEED_R * FEED_R) return;
    this.fed[i] = true; this.fedCount++;
    this.bowls?.setColorAt(i, _c.setHex(0x3cdc5a));
    const dDog = Math.hypot(p.x - this.dogX, p.z - this.dogZ);
    const pay = dDog < CLOSE_R ? PAY.job : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'fed a dog bowl' });
    this.game.hud.toast(`BOWL ${this.fedCount}/5 FED`, dDog < CLOSE_R ? `+${pay} dollars - fed with the dog close!` : `+${pay} dollars - dog was far away`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.45);
    if (this.fedCount >= 5) this.end(true, '');
  }

  private stepDog(d: number, p: THREE.Vector3) {
    this.walkT += d;
    this.catchCd -= d; if (this.biasT > 0) { this.biasT -= d; if (this.biasT <= 0) this.bias = 0; }
    let speed = 0;
    if (this.active) {
      const tx = p.x + this.pvx * 0.4, tz = p.z + this.pvz * 0.4;
      const dx = tx - this.dogX, dz = tz - this.dogZ;
      const dist = Math.hypot(dx, dz);
      const want = Math.atan2(dx, dz) + this.bias;
      let off = want - this.dogYaw;
      off = Math.atan2(Math.sin(off), Math.cos(off));
      this.dogYaw += off * Math.min(1, d * (2.2 + this.speedLevel * 0.3));
      speed = 4.6 + this.speedLevel * 0.55 + (dist > 30 ? 1.2 : 0) - (dist < 4 ? 1 : 0);
      if (dist < CATCH_R && this.catchCd <= 0) {
        this.catchCd = 3; this.left -= 10;
        const away = Math.atan2(this.dogX - p.x, this.dogZ - p.z);
        this.dogX = Math.max(CX - 31, Math.min(CX + 31, this.dogX + Math.sin(away) * 9));
        this.dogZ = Math.max(CZ - 4, Math.min(CZ + 15, this.dogZ + Math.cos(away) * 9));
        this.game.hud.toast('CAUGHT!', '-10 s - the dog got its treat from you instead');
        this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.6);
        if (this.left <= 0) { this.end(false, 'Caught with no time left'); return; }
      }
    } else {
      const a = this.walkT * 0.25;
      this.dogX = CX + Math.sin(a) * 6; this.dogZ = CZ + 2 + Math.cos(a) * 2.5;
      this.dogYaw = Math.atan2(Math.cos(a) * 6, -Math.sin(a) * 2.5);
      speed = 1.4;
    }
    this.dogX = Math.max(CX - 31, Math.min(CX + 31, this.dogX + Math.sin(this.dogYaw) * speed * d));
    this.dogZ = Math.max(CZ - 4, Math.min(CZ + 15, this.dogZ + Math.cos(this.dogYaw) * speed * d));
    this.dog.position.set(this.dogX, this.ground(this.dogX, this.dogZ) + Math.abs(Math.sin(this.walkT * (speed * 2.4))) * 0.05, this.dogZ);
    this.dog.rotation.y = this.dogYaw;
    if (this.tail) this.tail.rotation.x = 0.5 + Math.sin(this.walkT * 6) * 0.15;
    for (let i = 0; i < this.legs.length; i++) this.legs[i].rotation.x = Math.sin(this.walkT * (speed * 2.4) + (i % 2) * Math.PI) * 0.5;
  }

  /** 1 Hz: learn the player's turn; a reversal (>120 deg) speeds the dog up. */
  private stepLearn() {
    const p = this.game.player.position;
    if (this.havePrev) {
      const dx = p.x - this.px, dz = p.z - this.pz;
      if (dx * dx + dz * dz > 0.04) this.headNow = Math.atan2(dx, dz);
      this.px = p.x; this.pz = p.z;
    }
    if (!this.haveHead) { this.haveHead = true; this.headPrev = this.headNow; return; }
    let delta = this.headNow - this.headPrev;
    delta = Math.atan2(Math.sin(delta), Math.cos(delta));
    if (Math.abs(delta) > 0.7) {
      this.bias = delta * 0.6; this.biasT = 3;
      if (Math.abs(delta) > 2.0 && this.speedLevel < 4) {
        this.speedLevel++;
        this.bias = delta; this.biasT = 3;
        this.game.hud.toast('DOG LEARNED YOUR DOUBLE-BACK!', `Faster now: +${this.speedLevel} speed`);
        this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.45);
      }
    }
    this.headPrev = this.headNow;
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = nearCam;
    if (!nearCam) { this.setHud(''); return; }
    const open = this.hoursOpen();
    const p = this.game.player.position;
    const inter = (this.game as any).interact;
    this.startRing?.setVisible(open && !this.active && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64);

    if (!this.active) {
      if (open && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        inter?.offer({ id: 'dog-days-dash-start', x: CX, y: this.ground(CX, CZ) + 1, z: CZ, r: 6, priority: 6,
          label: `Start Dog Days Dash - 4 minutes, 5 bowls`, act: () => this.start() });
        this.setHud(`DOG DAYS DASH - ${OPEN_H}:00-${CLOSE_H}:00 - feed 5 bowls, the dog learns your turns`);
      } else this.setHud(open ? '' : `DOG DAYS DASH ${OPEN_H}:00-${CLOSE_H}:00`);
      this.stepDog(d, p);
      if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 14400) for (const m of this.peds) { try { m.update(d); } catch { /* anim optional */ } }
      return;
    }

    if (this.game.dead || this.game.player.vehicle) { this.end(false, this.game.dead ? 'You went down' : 'Get on foot - the dog only chases runners'); return; }
    this.left -= d;
    if (this.left <= 0) { this.end(false, 'Time up - the bowls went stale'); return; }

    // player velocity (smoothed) for prediction + heading
    if (this.havePrev) {
      this.pvx = this.pvx * 0.8 + ((p.x - this.px) / Math.max(d, 0.001)) * 0.2;
      this.pvz = this.pvz * 0.8 + ((p.z - this.pz) / Math.max(d, 0.001)) * 0.2;
    }
    this.stepDog(d, p);
    this.learnAcc += d;
    if (this.learnAcc >= 1) { this.learnAcc = 0; this.stepLearn(); }
    else if (this.havePrev) { this.px = p.x; this.pz = p.z; }

    // one blip: next unfed bowl
    for (let i = 0; i < 5; i++) if (!this.fed[i]) { this.blip.x = BOWLS[i].x; this.blip.z = BOWLS[i].z; break; }
    this.game.frameBlips.push(this.blip);

    for (let i = 0; i < 5; i++) {
      if (this.fed[i]) continue;
      if ((p.x - BOWLS[i].x) ** 2 + (p.z - BOWLS[i].z) ** 2 < FEED_R * FEED_R && !this.game.dead) {
        inter?.offer({ id: `dog-days-dash-bowl-${i}`, x: BOWLS[i].x, y: this.ground(BOWLS[i].x, BOWLS[i].z) + 1, z: BOWLS[i].z, r: 4, priority: 9,
          label: `Feed bowl ${this.fedCount + 1}/5 - ${Math.hypot(p.x - this.dogX, p.z - this.dogZ) < CLOSE_R ? `${PAY.job} dollars (dog close)` : `${PAY.petty} dollars`}`, act: () => this.feedBowl(i) });
      }
    }
    this.setHud(`DOG DASH ${this.fedCount}/5 BOWLS - ${Math.ceil(this.left)} s - DOG +${this.speedLevel} SPEED - ${Math.round(Math.hypot(p.x - this.dogX, p.z - this.dogZ))} m BEHIND`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.realHerd?.dispose();
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.bowls?.dispose();
    this.startRing?.remove();
    this.hud?.remove();
    delete (this.game as any).dogDaysDash;
  }
}
