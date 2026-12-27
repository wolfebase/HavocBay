import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 2400, CZ = 0, NEAR = 260;
const SHIFT_LEN = 300, WIND_PERIOD = 90, TICK = 10, PASSIVE_TICK = 30;
const SAVE_KEY = 'havocbay-windmill-angle';

function wrapPi(a: number): number { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; }
function deg(a: number): number { return Math.abs(wrapPi(a)) * 180 / Math.PI; }

export class WindmillAngle implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private head = new THREE.Group();
  private rotor = new THREE.Group();
  private flagArm = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private peds: CharacterModel[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private gy = 69.6;
  private sailYaw = 0;
  private windFrom = 0.6;
  private locked = false;
  private shift = 0;
  private goodLocks = 0;
  private windTimer = WIND_PERIOD;
  private payTimer = TICK;
  private passiveTimer = PASSIVE_TICK;
  private acc = 0;
  private lockHold = 0;
  private doubleWindow = false;
  private ringBand = -1;
  private earned = 0;

  constructor(private game: Game) {
    (game as any).windmillAngle = this;
    this.group.name = 'windmill-angle';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep fallback */ }
    this.load();
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.12, z: CZ, scale: 6, color: 0xffd23f, owner: this.group });
    this.makePeds();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}');
      if (typeof s.sailYaw === 'number' && Number.isFinite(s.sailYaw)) this.sailYaw = s.sailYaw;
      if (typeof s.locked === 'boolean') this.locked = s.locked;
    } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ sailYaw: this.sailYaw, locked: this.locked })); } catch { /* private mode */ }
  }

  private tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const c = new THREE.Color(hex);
    const n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g;
  }
  private part(g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
    const b = g.toNonIndexed();
    if (rx) b.rotateX(rx); if (ry) b.rotateY(ry); if (rz) b.rotateZ(rz);
    b.translate(x, y, z);
    return this.tint(b, hex);
  }
  private mesh(parts: THREE.BufferGeometry[], mat: THREE.Material, shadow = true): THREE.Mesh {
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return new THREE.Mesh(new THREE.BufferGeometry(), mat);
    this.geos.push(geo);
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = shadow; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
    return m;
  }

  private build() {
    const gy = this.gy;
    const pad = new THREE.CircleGeometry(16, 24).rotateX(-Math.PI / 2);
    pad.translate(CX, gy + 0.05, CZ);
    this.geos.push(pad);
    const padMesh = new THREE.Mesh(pad, mats.std({ color: 0x9a7d4f, roughness: 1 }));
    padMesh.receiveShadow = true; padMesh.matrixAutoUpdate = false; padMesh.updateMatrix();
    this.group.add(padMesh);

    // tower + mill house, one merged lit mesh each
    const tower: THREE.BufferGeometry[] = [];
    tower.push(this.part(new THREE.CylinderGeometry(2.1, 3.1, 11, 10), 0xb8ab96, CX, gy + 5.5, CZ));
    tower.push(this.part(new THREE.CylinderGeometry(2.5, 2.5, 0.5, 10), 0x8a7a5e, CX, gy + 11.1, CZ));
    tower.push(this.part(new THREE.BoxGeometry(0.7, 2.6, 0.2), 0x5a4326, CX, gy + 1.6, CZ + 2.95));
    this.group.add(this.mesh(tower, mats.std({ vertexColors: true, roughness: 0.9 })));

    const hx = 2389, hz = 8;
    const house: THREE.BufferGeometry[] = [];
    house.push(this.part(new THREE.BoxGeometry(7.5, 4.2, 5.2), 0xd9c9a3, hx, gy + 2.1, hz));
    house.push(this.part(new THREE.BoxGeometry(8.4, 0.4, 6), 0x7a5c36, hx, gy + 4.4, hz));
    house.push(this.part(new THREE.BoxGeometry(1.1, 2.3, 0.15), 0x4a3018, hx - 1.2, gy + 1.15, hz + 2.65));
    house.push(this.part(new THREE.BoxGeometry(1.2, 1.1, 0.12), 0x2e4a5e, hx + 1.6, gy + 2.6, hz + 2.65));
    house.push(this.part(new THREE.BoxGeometry(1.2, 1.1, 0.12), 0x2e4a5e, hx + 2.6, gy + 2.6, hz + 2.65));
    house.push(this.part(new THREE.ConeGeometry(4.6, 2.2, 4), 0xa34a2e, hx, gy + 5.6, hz, 0, Math.PI / 4));
    this.group.add(this.mesh(house, mats.std({ vertexColors: true, roughness: 0.9 })));

    // sail head + 4-blade rotor
    this.head.position.set(CX, gy + 12.6, CZ);
    const hubParts: THREE.BufferGeometry[] = [];
    hubParts.push(this.part(new THREE.CylinderGeometry(0.55, 0.55, 1.6, 8), 0x6b4a2a, 0, 0, 0.4, Math.PI / 2));
    hubParts.push(this.part(new THREE.BoxGeometry(0.5, 0.5, 1.2), 0x3a2a18, 0, 0, 0.2));
    const hub = this.mesh(hubParts, mats.std({ vertexColors: true, roughness: 0.7 }), false);
    this.head.add(hub);
    const blades: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const blade = new THREE.BoxGeometry(0.55, 4.8, 0.09).toNonIndexed();
      blade.translate(0, 2.9, 0);
      blade.rotateZ(i * Math.PI / 2);
      blades.push(this.tint(blade, 0xe8dfc8));
      const spar = new THREE.BoxGeometry(0.16, 4.8, 0.14).toNonIndexed();
      spar.translate(0, 2.9, 0);
      spar.rotateZ(i * Math.PI / 2);
      blades.push(this.tint(spar, 0x8a5f30));
    }
    const rotorMesh = this.mesh(blades, mats.std({ vertexColors: true, roughness: 0.8 }), false);
    rotorMesh.position.z = 1.15;
    this.rotor.add(rotorMesh);
    this.head.add(this.rotor);
    this.group.add(this.head);

    // wind flag
    const poleParts: THREE.BufferGeometry[] = [];
    poleParts.push(this.part(new THREE.CylinderGeometry(0.09, 0.12, 7, 6), 0x555c60, CX, gy + 3.5, CZ - 11));
    this.group.add(this.mesh(poleParts, mats.std({ vertexColors: true, roughness: 0.6 }), false));
    this.flagArm.position.set(CX, gy + 6.7, CZ - 11);
    const flagGeo = new THREE.BoxGeometry(2.0, 0.85, 0.05);
    this.geos.push(flagGeo);
    const flag = new THREE.Mesh(flagGeo, mats.basic({ color: 0xe23b3b }));
    flag.position.x = 1.0; flag.castShadow = false;
    this.flagArm.add(flag);
    this.group.add(this.flagArm);

    // dressed with PropKit
    props.add(this.group, 'tank', { x: 2409, z: 11, rotY: -0.4, text: 'MILL GRAIN', color: 0xc9a44a });
    props.add(this.group, 'stall', { x: 2386, z: -7, rotY: 0.5, text: 'FLOUR', color: 0xd8b25a });
    props.add(this.group, 'neon', { x: hx, y: gy + 3.6, z: hz + 2.75, text: 'WINDMILL', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: 2396, z: -9, rotY: 0.3 });
    props.add(this.group, 'crates', { x: 2393, z: 13, rotY: 0.2 });
    props.add(this.group, 'barrels', { x: 2406, z: -7, rotY: 0.1 });
  }

  private makePeds() {
    const spots: [number, number, number][] = [[2388, 11.5, 0.4], [2391, 12.5, -0.6], [2385, -5.5, 1.2], [2408, 8.5, 2.6]];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.25 + i * 0.17));
      m.object.position.set(spots[i][0], this.gy, spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 6 && h < 20; }
  private diffDeg(): number { return deg(this.windFrom - this.sailYaw); }

  private begin(force = false) {
    if (this.shift > 0 || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('MILL CLOSED', 'Open 06:00 to 20:00'); return; }
    if (!force && !charge(this.game, PAY.petty, 'windmill shift')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.shift = SHIFT_LEN; this.goodLocks = 0; this.earned = 0; this.payTimer = TICK;
    this.game.bus.emit('mission', { kind: 'start', id: 'windmill-angle', text: 'Set the sail into the wind' });
    this.game.hud.toast('SHIFT STARTED', 'A and D turn the sail - hold E to lock it');
  }
  start() { this.begin(true); }
  stop() { if (this.shift > 0) this.endShift(false); }
  cancel() { this.stop(); }

  private endShift(bonus: boolean) {
    this.shift = 0; this.setHud('');
    if (bonus && this.goodLocks >= 4) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'windmill shift bonus' });
      this.game.hud.toast('FULL SHIFT BONUS', `+${PAY.job} dollars for 4 good locks`);
    }
    this.game.bus.emit('mission', { kind: bonus ? 'pass' : 'abandon', id: 'windmill-angle' });
  }

  private tryLock() {
    if (this.shift <= 0 || this.locked) return;
    this.locked = true; this.lockHold = 0;
    const d = this.diffDeg();
    if (d <= 20) {
      this.goodLocks++;
      this.game.hud.toast('SAIL LOCKED IN THE WIND', `Good lock ${this.goodLocks}/4 - angle saved`);
    } else {
      this.game.hud.toast('SAIL LOCKED', `${Math.round(d)} degrees off the wind - pays nothing`);
    }
    this.save();
  }
  private unlock() {
    if (!this.locked) return;
    this.locked = false; this.lockHold = 0; this.save();
    this.game.hud.toast('SAIL UNLOCKED', 'A and D turn the head');
  }

  private shiftWind() {
    const old = this.windFrom;
    this.windFrom = old + (0.7 + Math.random() * 0.9) * (Math.random() < 0.5 ? -1 : 1);
    this.windTimer = WIND_PERIOD;
    if (this.locked) {
      this.doubleWindow = this.diffDeg() <= 20;
      if (this.doubleWindow) this.game.hud.toast('WIND MATCHED', 'Locked angle caught the shift - double pay');
    } else this.doubleWindow = false;
  }

  private payTick() {
    const d = this.diffDeg();
    if (d > 45) { this.game.hud.toast('OUT OF THE WIND', `${Math.round(d)} degrees off - no pay`); return; }
    const mult = this.doubleWindow ? 2 : 1;
    const amt = d <= 20 ? PAY.petty * mult : Math.round(PAY.petty / 2) * mult;
    this.earned += amt;
    this.game.bus.emit('cash', { amount: amt, reason: 'windmill sail pay' });
    this.game.hud.toast(d <= 20 ? 'WIND CAUGHT' : 'WEAK WIND', `+${amt} dollars`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = nearCam;
    if (nearCam) {
      const diff = this.diffDeg();
      const spin = diff <= 20 ? 2.4 : diff <= 45 ? 0.9 : 0.15;
      this.rotor.rotation.z -= d * spin;
      this.head.rotation.y = this.sailYaw;
      this.flagArm.rotation.y = this.windFrom + Math.PI;
      const band = diff <= 20 ? 0 : diff <= 45 ? 1 : 2;
      if (band !== this.ringBand) {
        this.ringBand = band;
        this.ring.setColor(band === 0 ? 0x4ade80 : band === 1 ? 0xffd23f : 0xff5544);
      }
      if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 16900) for (const p of this.peds) p.update(d);
      this.frameBlip();
    }
    this.updateOffer();
    if (this.shift > 0) this.stepShift(d);
    this.acc += d;
    if (this.acc >= 1) {
      this.acc -= 1;
      this.windTimer -= 1;
      if (this.windTimer <= 0) this.shiftWind();
      if (this.shift > 0) {
        this.payTimer -= 1;
        if (this.payTimer <= 0) { this.payTimer = TICK; this.payTick(); }
      } else if (this.locked && this.open()) {
        this.passiveTimer -= 1;
        if (this.passiveTimer <= 0) {
          this.passiveTimer = PASSIVE_TICK;
          if (this.diffDeg() <= 20) this.payTick();
        }
      }
    }
  }

  private frameBlip() {
    if (!this.game.player.vehicle && !this.game.dead && this.open()) this.game.frameBlips.push(this.blip);
  }

  private stepShift(d: number) {
    this.shift -= d;
    const p = this.game.player.position;
    const nearMill = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144 && !this.game.player.vehicle && !this.game.dead;
    if (nearMill && !this.locked) {
      const ax = this.game.input.axis('KeyA', 'KeyD');
      if (ax !== 0) this.sailYaw += ax * 1.15 * d;
      if (this.game.input.down('KeyE')) {
        this.lockHold += d;
        if (this.lockHold >= 0.8) this.tryLock();
      } else this.lockHold = 0;
    } else this.lockHold = 0;
    if (this.shift <= 0) { this.endShift(true); return; }
    if (nearMill && !this.locked) {
      (this.game as any).interact?.offer({
        id: 'windmill-lock', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 5, hold: 1,
        label: 'Lock the sail angle', act: () => this.tryLock(),
      });
    } else if (nearMill && this.locked) {
      (this.game as any).interact?.offer({
        id: 'windmill-unlock', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 5,
        label: 'Unlock the sail', act: () => this.unlock(),
      });
    }
    const mins = Math.ceil(this.shift / 60);
    this.setHud(this.locked
      ? `SAIL LOCKED ${Math.round(this.diffDeg())} deg off wind - ${this.goodLocks}/4 good locks - ${mins}m left`
      : `TURN SAIL ${Math.round(this.diffDeg())} deg off wind - hold E to lock - ${mins}m left`);
  }

  updateOffer() {
    const p = this.game.player.position;
    if (this.shift <= 0 && this.open() && !this.game.player.vehicle && !this.game.dead
      && (p.x - 2389) ** 2 + (p.z - 8) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'windmill-shift', x: 2389, y: this.gy + 1, z: 8, r: 4, priority: 4, hold: 1,
        label: `Set the sail - ${PAY.petty} dollars entry`, act: () => this.begin(),
      });
    }
  }

  debug() {
    return { active: this.shift > 0 || this.open(), visible: this.group.visible, sail: Math.round(this.sailYaw * 100) / 100, wind: Math.round(this.windFrom * 100) / 100, diffDeg: Math.round(this.diffDeg()), locked: this.locked, goodLocks: this.goodLocks, shiftLeft: Math.round(this.shift), earned: this.earned, open: this.open() };
  }
  busy(): boolean { return this.shift > 0; }

  dispose() {
    this.disposed = true;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    try { this.ring.remove(); } catch { /* already gone */ }
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).windmillAngle;
  }
}
