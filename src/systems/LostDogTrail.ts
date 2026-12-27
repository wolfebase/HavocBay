import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { dress, type Herd } from '../render/AnimalKit';

const CX = 448, CZ = 464;
const OWNER_Z = 505;
const NEAR = 280;
const TRAIL_TIME = 240;
const FOLLOW_R = 5;
const WAIT_R = 20;
const DOG_SPEED = 6.5;

export class LostDogTrail implements System {
  private realHerd: Herd | null = null; // real animals, see docs/COOKBOOK.md R24
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private startRing: InstHandle;
  private dogRing: InstHandle;
  private scentBatch: InstBatch | null = null;
  private blip: Blip = { x: CX, z: OWNER_Z, color: '#3cdc5a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private phase: 'idle' | 'trail' | 'done' = 'idle';
  private visibleNow = false;
  private dog: THREE.Mesh | null = null;
  private dogX = CX; private dogZ = CZ; private dogYaw = 0; private dogBob = 0;
  private owner: CharacterModel | null = null;
  private waypoints: { x: number; z: number }[] = [];
  private wp = 0;
  private timeLeft = TRAIL_TIME;
  private scentHot = true;
  private neverCold = true;
  private shortcutUsed = false;
  private culpritBarked = false;
  private culpritX = 0; private culpritZ = 0; private culpritIsPed = false;
  private scentAcc = 0;
  private reactT = 0;
  private waitToastCd = 0;
  private runSeed = 0;
  private lastSec = -1;

  constructor(private game: Game) {
    (game as any).lostDogTrail = this;
    this.group.name = 'lost-dog-trail';
    this.game.gfx.scene.add(this.group);
    this.buildDog();
    this.buildOwner();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.2, color: 0xffd23f, owner: this.group });
    this.dogRing = inst.add('ringThin', { x: CX, y: 0.05, z: CZ, scale: 1.6, color: 0x3cdc5a, owner: this.group });
    this.scentBatch = inst.batch('ring', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(1.3, 1, 1.3) });
    this.scentBatch.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    this.refreshScentMarks();
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  private buildDog() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); parts.push(g);
    };
    add(new THREE.BoxGeometry(0.42, 0.34, 0.95).toNonIndexed(), 0, 0.48, 0);
    add(new THREE.SphereGeometry(0.24, 12, 10).toNonIndexed(), 0, 0.66, 0.52);
    add(new THREE.BoxGeometry(0.16, 0.1, 0.22).toNonIndexed(), 0, 0.6, 0.78);
    add(new THREE.ConeGeometry(0.07, 0.22, 6).toNonIndexed(), -0.13, 0.92, 0.44);
    add(new THREE.ConeGeometry(0.07, 0.22, 6).toNonIndexed(), 0.13, 0.92, 0.44);
    add(new THREE.BoxGeometry(0.09, 0.42, 0.09).toNonIndexed(), -0.16, 0.21, 0.34);
    add(new THREE.BoxGeometry(0.09, 0.42, 0.09).toNonIndexed(), 0.16, 0.21, 0.34);
    add(new THREE.BoxGeometry(0.09, 0.42, 0.09).toNonIndexed(), -0.16, 0.21, -0.34);
    add(new THREE.BoxGeometry(0.09, 0.42, 0.09).toNonIndexed(), 0.16, 0.21, -0.34);
    add(new THREE.BoxGeometry(0.08, 0.08, 0.4).toNonIndexed(), 0, 0.62, -0.62, -0.5);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    this.dog = new THREE.Mesh(geo, mats.std({ color: 0xc98d4b, roughness: 0.85 }));
    this.dog.castShadow = false;
    this.dog.userData.hero = true;
    this.group.add(this.dog);
    this.realHerd = dress([this.dog], 'dog', { trial: true, owner: this.group });
    this.dog.position.set(CX, this.ground(CX, CZ), CZ);
  }

  private buildOwner() {
    const m = new CharacterModel(MODELS.woman);
    m.applyLook(randomLook('casual', true, () => 0.31));
    m.object.position.set(CX, this.ground(CX, OWNER_Z), OWNER_Z);
    m.object.visible = false;
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
    this.owner = m;
  }

  busy() { return this.phase === 'trail'; }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 19; }

  start() {
    if (this.disposed || this.phase === 'trail') return;
    this.runSeed++;
    const pts: { x: number; z: number }[] = [];
    const zs = [468, 473, 478, 483, 488, 493, 498, OWNER_Z];
    for (let i = 0; i < zs.length; i++) {
      const wig = i === 0 || i === zs.length - 1 ? 0 : ((this.runSeed * 37 + i * 23) % 21) - 10;
      pts.push({ x: CX + wig, z: zs[i] });
    }
    this.waypoints = pts;
    this.wp = 0;
    this.dogX = CX; this.dogZ = CZ;
    this.timeLeft = TRAIL_TIME;
    this.scentHot = true; this.neverCold = true;
    this.shortcutUsed = false; this.culpritBarked = false;
    this.scentAcc = 0; this.reactT = 0; this.lastSec = -1;
    this.culpritX = pts[3].x + 3; this.culpritZ = pts[3].z + 2;
    this.culpritIsPed = this.pickCulpritPed();
    if (this.owner) {
      this.owner.object.visible = true;
      this.owner.object.position.set(CX, this.ground(CX, OWNER_Z), OWNER_Z);
      this.owner.object.rotation.y = Math.PI;
    }
    this.phase = 'trail';
    if (this.scentBatch) this.scentBatch.visible = true;
    this.refreshScentMarks();
    this.setScentRingColor();
    this.game.hud.toast('LOST DOG', 'Follow the dog - stay within 5 m to keep the scent hot');
    this.bark(0.4);
    this.game.bus.emit('mission', { kind: 'start', id: 'lost-dog-trail', text: 'Follow the dog to its owner' });
  }

  private pickCulpritPed(): boolean {
    const peds: { position?: THREE.Vector3 }[] = (this.game as any).pedestrians?.peds ?? [];
    for (const p of peds) {
      if (!p.position) continue;
      if (Math.hypot(p.position.x - this.culpritX, p.position.z - this.culpritZ) < 14) return true;
    }
    return false;
  }

  stop() {
    if (this.phase === 'idle') return;
    this.phase = 'idle';
    this.setHud('');
    if (this.scentBatch) this.scentBatch.visible = false;
    if (this.owner) this.owner.object.visible = false;
    this.dogX = CX; this.dogZ = CZ;
  }

  cancel() { this.stop(); }
  abort() { this.stop(); }

  private bark(volume: number) {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume, position: new THREE.Vector3(this.dogX, 1, this.dogZ) });
  }

  private takeShortcut() {
    if (this.phase !== 'trail' || this.shortcutUsed || this.wp < 2) return;
    this.shortcutUsed = true;
    this.timeLeft += 20;
    this.scentHot = false; this.neverCold = false;
    this.wp = Math.min(this.wp + 2, this.waypoints.length - 1);
    this.reactT = 3;
    this.game.hud.toast('SHORTCUT!', '20 seconds saved - the scent went cold');
    this.bark(0.7);
    this.refreshScentMarks();
    this.setScentRingColor();
  }

  private reunite() {
    if (this.phase !== 'trail') return;
    const cold = !this.scentHot || !this.neverCold;
    let pay = PAY.gig;
    if (!cold) pay = PAY.gig * 2;
    else {
      this.timeLeft -= 10;
      if (this.timeLeft <= 0) { this.fail('Cold and out of time'); return; }
    }
    this.game.bus.emit('cash', { amount: pay, reason: 'lost dog reunion' });
    this.game.hud.toast(cold ? 'REUNITED' : 'HOT REUNION!', `+${pay} dollars${cold ? ' - cold scent' : ' - scent never went cold'}`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'lost-dog-trail' });
    this.phase = 'done';
    this.setHud('');
    if (this.owner?.ready) this.owner.play('idle', 0.15);
    this.bark(0.8);
    window.setTimeout(() => { if (!this.disposed && this.phase === 'done') this.stop(); }, 4000);
  }

  private fail(reason: string) {
    this.game.hud.toast('LOST THE TRAIL', reason);
    this.game.bus.emit('mission', { kind: 'fail', id: 'lost-dog-trail' });
    this.stop();
  }

  private refreshScentMarks() {
    if (!this.scentBatch) return;
    const m = new THREE.Matrix4();
    const c = new THREE.Color();
    for (let i = 0; i < 6; i++) {
      const p = this.waypoints[Math.min(i + 1, Math.max(0, this.waypoints.length - 1))];
      if (p) m.makeTranslation(p.x, this.ground(p.x, p.z) + 0.06, p.z);
      else m.makeTranslation(CX, 0.06, CZ + i * 5);
      this.scentBatch.setMatrixAt(i, m);
      this.scentBatch.setColorAt(i, c.setHex(this.wp > i ? 0x3cdc5a : 0xffd23f));
    }
  }

  private setScentRingColor() {
    if (this.dogRing) this.dogRing.setColor(this.scentHot ? 0x3cdc5a : 0xff4433);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.visibleNow = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const distStart = Math.hypot(p.x - CX, p.z - CZ);
    if (this.phase === 'idle') {
      if (onFoot && distStart < 6) {
        if (this.open()) {
          (this.game as any).interact?.offer({
            id: 'lost-dog-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
            label: `Help find the lost dog - finish ${PAY.gig} dollars`,
            act: () => this.start(),
          });
        } else {
          (this.game as any).interact?.offer({
            id: 'lost-dog-closed', x: CX, y: 1, z: CZ, r: 6, priority: 3,
            label: 'Lost dog patrol 07:00-19:00', act: () => this.game.hud.toast('DOG PATROL CLOSED', 'The dog patrol runs 07:00-19:00'),
          });
        }
        this.setHud('A lost dog waits here - follow its nose');
      } else this.setHud('');
      this.idleDog(d);
      return;
    }
    if (this.phase === 'done') { this.setHud(''); return; }
    if (!onFoot) {
      this.setHud('Get out of the vehicle - the dog waits for you on foot');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.fail('Out of time'); return; }
    this.reactT = Math.max(0, this.reactT - d);
    const toDog = Math.hypot(p.x - this.dogX, p.z - this.dogZ);
    this.scentAcc += d;
    if (this.scentAcc >= 1) {
      this.scentAcc = 0;
      const was = this.scentHot;
      this.scentHot = toDog <= FOLLOW_R;
      if (!this.scentHot && was) { this.neverCold = false; this.game.hud.toast('SCENT COLD', 'Catch up to the dog'); }
      this.setScentRingColor();
    }
    if (this.wp < this.waypoints.length) {
      const t = this.waypoints[this.wp];
      const dx = t.x - this.dogX, dz = t.z - this.dogZ;
      const len = Math.hypot(dx, dz);
      if (len < 1.2) {
        this.wp++;
        if (this.wp >= 2 && this.wp < this.waypoints.length - 1) this.refreshScentMarks();
      } else if (toDog < WAIT_R && this.reactT <= 0) {
        const sp = DOG_SPEED * d;
        const step = Math.min(sp, len);
        this.dogX += (dx / len) * step;
        this.dogZ += (dz / len) * step;
        this.dogYaw = Math.atan2(dx, dz);
      } else if (toDog >= WAIT_R && this.waitToastCd <= 0) {
        this.waitToastCd = 8;
        this.game.hud.toast('THE DOG WAITS', 'Stay within 20 m - it will not run off without you');
      }
    }
    this.waitToastCd = Math.max(0, this.waitToastCd - d);
    if (!this.culpritBarked && Math.hypot(this.dogX - this.culpritX, this.dogZ - this.culpritZ) < 4) {
      this.culpritBarked = true;
      this.reactT = 2;
      this.game.hud.toast(this.culpritIsPed ? 'THE DOG BARKS!' : 'THE DOG BARKS!', this.culpritIsPed ? 'That ped let the dog loose' : 'Something spooked the dog');
      this.bark(0.9);
    }
    if (this.dog) {
      const gy = this.ground(this.dogX, this.dogZ);
      const moving = this.wp < this.waypoints.length && toDog < WAIT_R && this.reactT <= 0;
      this.dogBob += d * (moving ? 11 : 3);
      const wag = this.scentHot ? Math.sin(this.game.time * 9) * 0.16 : Math.sin(this.game.time * 2) * 0.04;
      this.dog.position.set(this.dogX, gy + Math.abs(Math.sin(this.dogBob)) * 0.05, this.dogZ);
      this.dog.rotation.y = this.dogYaw + wag;
      if (this.reactT > 0) this.dog.position.y = gy + Math.abs(Math.sin(this.game.time * 18)) * 0.18;
    }
    if (this.dogRing) this.dogRing.set(this.dogX, this.ground(this.dogX, this.dogZ) + 0.05, this.dogZ, this.scentHot ? 1.5 + Math.sin(this.game.time * 5) * 0.15 : 1.2);
    const ownerDist = Math.hypot(p.x - CX, p.z - OWNER_Z);
    if (ownerDist < 4.5 && this.wp >= this.waypoints.length) {
      (this.game as any).interact?.offer({
        id: 'lost-dog-reunite', x: CX, y: 1, z: OWNER_Z, r: 5, priority: 6, hold: 1,
        label: this.scentHot && this.neverCold ? `Reunite the dog - hot scent, ${PAY.gig * 2} dollars` : `Reunite the dog - ${PAY.gig} dollars`,
        act: () => this.reunite(),
      });
    }
    if (!this.shortcutUsed && this.wp >= 2 && this.wp <= 3) {
      const fork = this.waypoints[2];
      if (Math.hypot(p.x - fork.x, p.z - fork.z) < 6) {
        (this.game as any).interact?.offer({
          id: 'lost-dog-shortcut', x: fork.x, y: 1, z: fork.z, r: 6, priority: 5,
          label: 'Take the shortcut - saves 20 seconds, scent goes cold',
          act: () => this.takeShortcut(),
        });
      }
    }
    if (this.wp < this.waypoints.length) this.blip.x = this.waypoints[Math.min(this.wp, this.waypoints.length - 1)].x;
    this.blip.z = OWNER_Z;
    this.game.frameBlips.push(this.blip);
    const sec = Math.ceil(this.timeLeft);
    if (sec !== this.lastSec) {
      this.lastSec = sec;
      this.setHud(`LOST DOG - ${sec}s left - SCENT ${this.scentHot ? 'HOT' : 'COLD'}${this.neverCold ? ' - keep it hot for double' : ''}`);
    }
  }

  private idleDog(d: number) {
    if (!this.dog) return;
    this.dogBob += d * 2;
    const gy = this.ground(CX, CZ);
    this.dog.position.set(CX, gy + Math.abs(Math.sin(this.dogBob)) * 0.03, CZ);
    this.dog.rotation.y = Math.sin(this.game.time * 0.6) * 0.4;
    this.dogRing?.set(CX, gy + 0.05, CZ, 1.5 + Math.sin(this.game.time * 3) * 0.15);
  }

  debug() {
    return { active: this.phase === 'trail', visible: this.visibleNow, phase: this.phase, scentHot: this.scentHot, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), dogX: this.dogX, dogZ: this.dogZ, wp: this.wp, totalWp: this.waypoints.length };
  }

  dispose() {
    this.disposed = true;
    this.realHerd?.dispose();
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.startRing?.remove();
    this.dogRing?.remove();
    this.scentBatch?.dispose();
    this.hud?.remove();
    delete (this.game as any).lostDogTrail;
  }
}
