/**
 * S4241 - Crown Heights Gold Drop, streak rebuild: push your luck.
 * One stone gold front (front faces west, toward street x = 164) with a
 * gold GOLD sign, one coin chute over a brass tray, and a streak rail.
 * The streak lamp climbs the rail and the front lamp pulses on one
 * unique emissive material. A 150-second drop for PAY.petty: drop only
 * while the lamp burns bright - a clean drop adds PAY.petty plus a
 * doubling streak bonus to the pot, a miss costs 10 s and busts the
 * streak and the pot. Walk away to bank the pot; 6 clean drops in a
 * row also pay PAY.job. Parked car at the kerb, (170.5, -376), ground y 0.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 176, CZ = -376;
const NEAR = 300, GOAL = 6, DUR = 150, CYCLE = 6, CLEAN_FROM = 3.4;
const TRAY_X = 176.5, TRAY_Z = -376;
const CAR_X = 170.5, CAR_Z = -376;
const BANK_DIST2 = 18 * 18;
const _pos = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _s = new THREE.Vector3(0.5, 0.12, 0.5);

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class CrownGoldDrop implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private ownGeos: THREE.BufferGeometry[] = [];
  private hullMat = mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 });
  private lampMat = mats.unique({ color: 0xb8860b, roughness: 0.35, metalness: 0.85, emissive: 0xffb02e, emissiveIntensity: 0.6 });
  private ring: InstHandle | null = null;
  private coins: InstBatch | null = null;
  private lamp: THREE.Mesh | null = null;
  private lampStreak = -1;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = DUR;
  private streak = 0;
  private pot = 0;
  private lastVisible: boolean | null = null;

  constructor(private game: Game) {
    (game as any).crownGoldDrop = this;
    this.group.name = 'crown-gold-drop';
    game.gfx.scene.add(this.group);
    this.buildFront();
    this.buildDressing();
    this.spawnCar();
    this.ring = inst.add('ring', { x: TRAY_X, y: 0.06, z: TRAY_Z, scale: 3, color: 0xffd23f, owner: this.group });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false, 'You went down mid-drop', 0); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'crowngolddrop', name: 'GOLD DROP', glyph: 'C', bg: '#b8860b',
      rows: () => [{ t: 'Streak Gold Drop', s: this.active ? `Streak ${this.streak}/${GOAL} - pot ${this.pot} - ${Math.ceil(this.left)}s left` : `${PAY.petty} dollars entry, 6 clean drops pay ${PAY.job} dollars`, act: () => { if (!this.active) this.start(); } }],
    });
  }

  busy(): boolean { return this.active; }
  stop() { if (this.active) this.finish(false, 'Drop called off', 0); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private cleanNow(): boolean { return (this.game.time % CYCLE) >= CLEAN_FROM; }

  private nextBonus(): number { return Math.min(160, 10 * 2 ** this.streak); }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz);
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    // Stone drop front with gold trim, on the pavement.
    put(new THREE.BoxGeometry(0.9, 4.2, 7.2), 0x6b6558, 179.2, 2.1, CZ);
    put(new THREE.BoxGeometry(1.1, 0.35, 7.6), 0x565046, 179.2, 4.3, CZ);
    put(new THREE.BoxGeometry(1.1, 0.3, 7.6), 0x3f3a33, 179.2, 0.15, CZ);
    put(new THREE.BoxGeometry(0.25, 4.2, 0.5), 0x8a7d5a, 178.6, 2.1, CZ - 3.4);
    put(new THREE.BoxGeometry(0.25, 4.2, 0.5), 0x8a7d5a, 178.6, 2.1, CZ + 3.4);
    put(new THREE.BoxGeometry(0.3, 0.9, 2.6), 0x2f8f5b, 178.6, 1.6, CZ);
    put(new THREE.BoxGeometry(0.16, 3.2, 0.5), 0xc9a227, 178.55, 3.0, CZ);
    // Coin chute: angled pipe from the front top down to the brass tray.
    put(new THREE.CylinderGeometry(0.22, 0.28, 3.2, 10), 0x8a8f96, 177.6, 2.4, CZ, 0, 0, 1.05);
    put(new THREE.BoxGeometry(0.6, 0.5, 0.6), 0x2a2e33, 177.6, 1.0, CZ);
    // Streak rail: a horizontal bar above the front, lamp climbs it.
    put(new THREE.CylinderGeometry(0.06, 0.06, 6.4, 8), 0xc9a227, 178.5, 3.7, CZ, Math.PI / 2);
    put(new THREE.BoxGeometry(0.12, 0.5, 0.12), 0x565046, 178.5, 3.5, CZ - 3.2);
    put(new THREE.BoxGeometry(0.12, 0.5, 0.12), 0x565046, 178.5, 3.5, CZ + 3.2);
    // Brass tray on a low stone plinth.
    put(new THREE.BoxGeometry(2.2, 0.35, 2.2), 0x565046, TRAY_X, 0.35, TRAY_Z);
    put(new THREE.BoxGeometry(1.7, 0.18, 1.7), 0xb8860b, TRAY_X, 0.62, TRAY_Z);
    // Front lamp post beside the tray.
    put(new THREE.CylinderGeometry(0.09, 0.11, 2.6, 8), 0x2f2f33, TRAY_X - 1.6, 1.3, TRAY_Z - 1.6);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.ownGeos.push(merged);
    const mesh = new THREE.Mesh(merged, this.hullMat);
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.noBatch = true;
    this.group.add(mesh);
    // One lamp mesh on the one unique material: streak lamp on the rail
    // plus a front lamp head over the tray (same material, pulses together).
    const lampGeo = new THREE.SphereGeometry(0.18, 10, 8);
    this.ownGeos.push(lampGeo);
    const frontLamp = new THREE.Mesh(lampGeo, this.lampMat);
    frontLamp.position.set(TRAY_X - 1.6, 2.65, TRAY_Z - 1.6);
    frontLamp.castShadow = false; frontLamp.userData.noBatch = true;
    this.group.add(frontLamp);
    this.lamp = new THREE.Mesh(lampGeo, this.lampMat);
    this.lamp.castShadow = false; this.lamp.userData.noBatch = true;
    this.group.add(this.lamp);
    this.placeLamp();
  }

  private placeLamp() {
    if (!this.lamp || this.lampStreak === this.streak) return;
    this.lampStreak = this.streak;
    this.lamp.position.set(178.5, 3.7, CZ - 3 + this.streak * 1.2);
  }

  private buildDressing() {
    props.add(this.group, 'neon', { x: 178.5, y: 3.4, z: CZ, rotY: -Math.PI / 2, text: 'GOLD', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: 174.6, z: CZ + 4.2 });
    props.add(this.group, 'floodlight', { x: 174.6, z: CZ - 4.2, rotY: Math.PI / 2 });
    props.add(this.group, 'cones', { x: 174.8, z: CZ + 2.4, rotY: 0.3, color: 0xff7722 });
    props.add(this.group, 'crates', { x: 175.2, z: CZ + 4.6, rotY: -0.4 });
    props.add(this.group, 'barrier', { x: 175.0, z: CZ - 4.6, rotY: -Math.PI / 2, color: 0xffd23f });
  }

  private spawnCar() {
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CAR_X, 0.9, CAR_Z), Math.PI / 2, 0xb8860b);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'streak gold drop')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the drop`); return; }
    this.active = true; this.left = DUR; this.streak = 0; this.pot = 0;
    this.setCoinsVisible(false);
    this.ring?.setVisible(false);
    this.placeLamp();
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-gold-drop', text: 'Drop only while the lamp burns bright - walk away to bank' });
    this.game.hud.toast('STREAK GOLD DROP', 'Drop while the lamp is bright - a miss busts the streak');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _pos.set(CX, 1, CZ) });
  }

  private setCoinsVisible(show: boolean) {
    if (!this.coins) this.coins = inst.batch('disc', GOAL, { owner: this.group, base: _m.makeScale(0.5, 0.12, 0.5), color: 0xffd23f });
    if (!show) { this.coins.count = 0; this.coins.visible = false; return; }
    this.coins.count = this.streak;
    this.coins.visible = true;
    for (let i = 0; i < this.streak; i++) {
      _m.compose(_pos.set(TRAY_X - 0.45 + (i % 3) * 0.45, 0.75, TRAY_Z - 0.4 + Math.floor(i / 3) * 0.45), _q.identity(), _s);
      this.coins.setMatrixAt(i, _m);
    }
  }

  private tryDrop() {
    if (!this.active || this.disposed) return;
    if (this.cleanNow()) {
      const gain = PAY.petty + this.nextBonus();
      this.streak++;
      this.pot += gain;
      this.setCoinsVisible(true);
      this.placeLamp();
      this.game.hud.toast(`CLEAN x${this.streak}`, `+${gain} dollars to the pot - ${this.pot} dollars, risk one more or walk away`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: _pos.set(TRAY_X, 1, TRAY_Z) });
      if (this.streak >= GOAL) this.finish(true, `Six clean drops - pot banked plus ${PAY.job} dollars`, this.pot + PAY.job);
    } else {
      this.left = Math.max(0, this.left - 10);
      this.streak = 0; this.pot = 0;
      this.setCoinsVisible(false);
      this.placeLamp();
      this.game.hud.toast('BUST!', '-10 seconds - streak and pot wiped, drop again when the lamp is bright');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _pos.set(TRAY_X, 1, TRAY_Z) });
      if (this.left <= 0) this.finish(false, 'Busted too often - the drop window closed', 0);
    }
  }

  private finish(won: boolean, why: string, payout: number) {
    if (!this.active) return;
    this.active = false;
    this.streak = 0; this.pot = 0;
    this.setCoinsVisible(false);
    this.ring?.setVisible(true);
    this.placeLamp();
    this.setHud('');
    if (payout > 0) this.game.bus.emit('cash', { amount: payout, reason: won ? 'streak gold drop - six clean' : 'streak gold drop banked' });
    this.game.bus.emit('mission', { kind: won ? 'pass' : 'fail', id: 'crown-gold-drop', text: why });
    this.game.hud.toast(won ? 'STREAK BANKED!' : 'DROP OVER', payout > 0 ? `+${payout} dollars` : why);
    if (won) (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: _pos.set(CX, 1, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      if (this.lastVisible !== false) { this.lastVisible = false; this.group.visible = false; }
      return;
    }
    if (this.lastVisible !== true) { this.lastVisible = true; this.group.visible = true; }
    const d = Math.min(dt, 0.05);
    this.lampMat.emissiveIntensity = this.cleanNow() ? 1.2 + Math.sin(this.game.time * 6) * 0.3 : 0.4 + Math.sin(this.game.time * 2) * 0.12;
    const p = this.game.player.position;
    if (this.active) {
      this.left -= d;
      if (this.left <= 0) { this.finish(false, 'The 150-second drop window closed', 0); return; }
      this.game.frameBlips.push(this.blip);
      if (!this.game.player.vehicle && !this.game.dead && (p.x - TRAY_X) ** 2 + (p.z - TRAY_Z) ** 2 > BANK_DIST2) {
        this.finish(false, 'Walked away - streak banked', this.pot);
        return;
      }
    }
    if (this.game.player.vehicle || this.game.dead) {
      this.setHud(this.active ? `STREAK ${this.streak}/${GOAL} - POT ${this.pot} - ${Math.ceil(this.left)}s left` : '');
      return;
    }
    if (!this.active) {
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'crown-gold-drop-start', x: CX, y: 1.2, z: CZ, r: 6, priority: 4,
          label: `Start the streak drop - ${PAY.petty} dollars, 6 clean drops pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud(`GOLD DROP - ${PAY.petty} dollars to start`);
      } else this.setHud('');
      return;
    }
    if ((p.x - TRAY_X) ** 2 + (p.z - TRAY_Z) ** 2 < 16) {
      const clean = this.cleanNow();
      (this.game as any).interact?.offer({
        id: 'crown-gold-drop-drop', x: TRAY_X, y: 1.2, z: TRAY_Z, r: 4, priority: clean ? 7 : 5,
        label: clean ? `Drop - lamp bright! Next +${PAY.petty + this.nextBonus()} dollars, streak ${this.streak}/${GOAL}` : `Drop - lamp dim, streak ${this.streak}/${GOAL}, pot ${this.pot}`,
        act: () => this.tryDrop(),
      });
    }
    this.setHud(`STREAK ${this.streak}/${GOAL} POT ${this.pot} - ${Math.ceil(this.left)}s - ${this.cleanNow() ? 'DROP NOW' : 'wait for bright'}`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, streak: this.streak, pot: this.pot, left: Math.ceil(this.left), clean: this.cleanNow() };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.ring?.remove();
    this.ring = null;
    if (this.coins) { this.coins.dispose(); this.coins = null; }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownGeos) g.dispose();
    this.lampMat.dispose();
    delete (this.game as any).crownGoldDrop;
  }
}
