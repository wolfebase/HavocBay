/**
 * S4244 - Crown Fountain Stars, the cup rebuild. The jet is the star:
 * one arm sweeps cup to cup and a star only shines while the jet is over
 * its cup, so you chase the jet and never the stars. One offer starts a
 * 150-second show for PAY.petty; a shine on the jet counts, a dry shine
 * costs 10 s, and 6 clean shines bank PAY.job. Fountain front at
 * (-41, -41), ground y 0, flat, stone with green and gold trim.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -41, CZ = -41;
const NEAR = 300, GOAL = 6, DUR = 150, DRY_COST = 10;
const N_CUPS = 5, PIVOT_Z = CZ - 2.8, RADIUS = 4.6, HIT = 0.16;
const _pos = new THREE.Vector3();

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class CrownFountainStars implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private ownGeos: THREE.BufferGeometry[] = [];
  private hullMat = mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 });
  private glowMat = mats.unique({ color: 0xffe6a8, emissive: 0xffb020, emissiveIntensity: 1.2, roughness: 0.2 });
  private armGroup = new THREE.Group();
  private jet: THREE.Mesh | null = null;
  private cupAngles: number[] = [];
  private cupX: number[] = [];
  private cupZ: number[] = [];
  private cupRings: InstHandle[] = [];
  private cupHit: boolean[] = [];
  private cupShined: boolean[] = [];
  private cupRingGold: boolean[] = [];
  private restRing: InstHandle | null = null;
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = DUR;
  private clean = 0;
  private angle = -0.65;
  private lastVisible: boolean | null = null;

  constructor(private game: Game) {
    (game as any).crownFountainStars = this;
    this.group.name = 'crown-fountain-stars';
    game.gfx.scene.add(this.group);
    for (let i = 0; i < N_CUPS; i++) {
      const a = -0.65 + i * 0.325;
      this.cupAngles.push(a);
      this.cupX.push(CX + Math.sin(a) * RADIUS);
      this.cupZ.push(PIVOT_Z + Math.cos(a) * RADIUS);
      this.cupHit.push(false);
      this.cupShined.push(false);
      this.cupRingGold.push(false);
    }
    this.buildFountain();
    this.buildArm();
    this.buildDressing();
    this.spawnPed();
    this.spawnCar();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-show'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'fountainstars', name: 'FOUNTAIN OF STARS', glyph: 'S', bg: '#2f8f5b',
      rows: () => [
        { t: 'Fountain of Stars', s: this.active ? `${this.clean}/${GOAL} clean shines - ${Math.ceil(this.left)}s left` : `${PAY.petty} dollars entry, 6 clean shines pays ${PAY.job} dollars`, act: () => { if (!this.active) this.start(); } },
      ],
    });
  }

  busy(): boolean { return this.active; }
  stop() { if (this.active) this.end(false, 'Show called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private buildFountain() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz);
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    put(new THREE.BoxGeometry(11, 0.3, 8), 0x8d8578, CX, 0.15, CZ + 0.5);            // platform
    put(new THREE.BoxGeometry(10, 2.6, 0.6), 0xb8b0a0, CX, 1.3, CZ - 3.2);            // stone front wall
    put(new THREE.BoxGeometry(10.2, 0.14, 0.72), 0xd4a017, CX, 2.68, CZ - 3.2);        // gold trim
    put(new THREE.BoxGeometry(10.2, 0.14, 0.72), 0x2f8f5b, CX, 0.2, CZ - 3.2);         // green foot
    for (const s of [-1, 1]) {
      put(new THREE.BoxGeometry(0.7, 3.0, 0.7), 0x9aa3ad, CX + s * 4.7, 1.5, CZ - 3.2);   // pillars
      put(new THREE.BoxGeometry(0.8, 0.14, 0.8), 0xd4a017, CX + s * 4.7, 3.05, CZ - 3.2); // gold caps
    }
    put(new THREE.BoxGeometry(0.5, 1.0, 0.5), 0x9aa3ad, CX, 0.8, PIVOT_Z);             // arm column
    put(new THREE.CylinderGeometry(0.3, 0.34, 0.14, 12), 0xd4a017, CX, 1.32, PIVOT_Z);  // gold pivot cap
    put(new THREE.CircleGeometry(3.2, 24), 0x2f7fc9, CX, 0.32, CZ + 1, -Math.PI / 2);   // water sheet
    for (let i = 0; i < N_CUPS; i++) {
      const x = this.cupX[i], z = this.cupZ[i];
      put(new THREE.CylinderGeometry(0.12, 0.16, 0.5, 10), 0x9aa3ad, x, 0.55, z);       // stem
      put(new THREE.CylinderGeometry(0.38, 0.22, 0.35, 14), i % 2 ? 0x2f8f5b : 0xd4a017, x, 0.95, z); // bowl
      put(new THREE.TorusGeometry(0.36, 0.05, 8, 16), 0xd4a017, x, 1.14, z, Math.PI / 2); // rim
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.ownGeos.push(merged);
      const mesh = new THREE.Mesh(merged, this.hullMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.userData.noBatch = true;
      this.group.add(mesh);
    }
    const lampGeo = new THREE.SphereGeometry(0.22, 12, 10);
    this.ownGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.glowMat);
    lamp.position.set(CX, 3.45, CZ - 3.2);
    lamp.castShadow = false; lamp.userData.noBatch = true;
    this.group.add(lamp);
  }

  private buildArm() {
    this.armGroup.position.set(CX, 1.35, PIVOT_Z);
    this.armGroup.userData.noBatch = true;
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz);
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    put(new THREE.BoxGeometry(0.22, 0.18, 4.6), 0x9aa3ad, 0, 0, 2.3);                  // arm beam
    put(new THREE.BoxGeometry(0.26, 0.22, 0.7), 0xd4a017, 0, 0, -0.35);               // counterweight
    put(new THREE.CylinderGeometry(0.2, 0.2, 0.34, 12), 0xd4a017, 0, 0, 0, Math.PI / 2); // pivot drum
    put(new THREE.CylinderGeometry(0.13, 0.18, 0.4, 10), 0x2f8f5b, 0, 0.28, 4.6);       // nozzle
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.ownGeos.push(merged);
      const arm = new THREE.Mesh(merged, this.hullMat);
      arm.castShadow = false; arm.userData.noBatch = true;
      this.armGroup.add(arm);
    }
    const jetGeo = new THREE.CylinderGeometry(0.07, 0.24, 1, 10);
    jetGeo.translate(0, 0.5, 0);
    this.ownGeos.push(jetGeo);
    this.jet = new THREE.Mesh(jetGeo, this.glowMat);
    this.jet.position.set(0, 0.45, 4.6);
    this.jet.scale.y = 2.4;
    this.jet.castShadow = false; this.jet.userData.noBatch = true;
    this.armGroup.add(this.jet);
    this.group.add(this.armGroup);
    for (let i = 0; i < N_CUPS; i++) {
      const h = inst.add('ring', { x: this.cupX[i], y: 0.06, z: this.cupZ[i], scale: 1.2, color: 0x2fd06a, owner: this.group });
      h.setVisible(false);
      this.cupRings.push(h);
    }
    this.restRing = inst.add('ring', { x: CX, y: 0.06, z: CZ + 1, scale: 3, color: 0xffd23f, owner: this.group });
  }

  private buildDressing() {
    props.add(this.group, 'neon', { x: CX, y: 2.1, z: CZ - 2.8, text: 'STARS', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 6, z: CZ + 6.5 });
    props.add(this.group, 'floodlight', { x: CX + 6, z: CZ + 6.5, rotY: -Math.PI / 2 });
    props.add(this.group, 'cones', { x: CX - 4.5, z: CZ + 6.5, rotY: Math.PI / 2 });
    props.add(this.group, 'crates', { x: CX + 4.5, z: CZ + 6.5 });
    props.add(this.group, 'barrier', { x: CX, z: CZ + 6.5, rotY: Math.PI / 2 });
  }

  private spawnPed() {
    try {
      const m = new CharacterModel(MODELS.woman);
      m.applyLook(randomLook('casual', true, () => 0.71));
      m.object.position.set(CX + 3, 0, CZ + 5);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }

  private spawnCar() {
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : Object.keys(VEHICLE_SPECS)[0];
    if (!kind) return;
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(-72.5, 0.9, CZ), Math.PI / 2, 0x2f8f5b);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'fountain of stars show')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to run the star show`); return; }
    this.active = true; this.left = DUR; this.clean = 0;
    this.cupShined.fill(false);
    this.refreshRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-fountain-stars', text: 'Shine 5 cups only while the jet hits them' });
    this.game.hud.toast('FOUNTAIN OF STARS', 'Shine only while the jet hits a cup');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _pos.set(CX, 1, CZ) });
  }

  /** Shine the cup the jet currently hits. No hit = dry shine, -10 s. */
  private shine() {
    if (!this.active || this.disposed) return;
    const hit = this.hitCup();
    if (hit < 0) {
      this.left = Math.max(0, this.left - DRY_COST);
      this.game.hud.toast('DRY SHINE', `-10 s - the jet is not over a cup (left ${Math.ceil(this.left)}s)`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _pos.set(CX, 1, CZ) });
      if (this.left <= 0) this.end(false, 'The show window closed');
      return;
    }
    if (this.cupShined[hit]) {
      this.game.hud.toast(`CUP ${hit + 1} ALREADY SHINED`, 'Wait for the jet to leave, then shine it again');
      return;
    }
    this.cupShined[hit] = true;
    this.clean++;
    this.refreshRings();
    this.game.hud.toast(`CUP ${hit + 1} SHINES ${this.clean}/${GOAL}`, 'Jet on the cup - clean shine');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.8, position: _pos.set(this.cupX[hit], 1, this.cupZ[hit]) });
    if (this.clean >= GOAL) this.end(true, 'Six clean shines, jet on every cup');
  }

  private hitCup(): number {
    for (let i = 0; i < N_CUPS; i++) if (Math.abs(this.angle - this.cupAngles[i]) < HIT) return i;
    return -1;
  }

  private refreshRings() {
    for (let i = 0; i < N_CUPS; i++) {
      const gold = this.cupHit[i] || this.cupShined[i];
      if (gold !== this.cupRingGold[i]) { this.cupRingGold[i] = gold; this.cupRings[i]?.setColor(gold ? 0xffd23f : 0x2fd06a); }
      this.cupRings[i]?.setVisible(this.active);
    }
    this.restRing?.setVisible(!this.active);
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.cupHit.fill(false);
    this.cupShined.fill(false);
    this.cupRingGold.fill(false);
    this.refreshRings();
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'fountain of stars banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-fountain-stars', text: 'Fountain of Stars banked' });
      this.game.hud.toast('SHOW BANKED!', `${why} - +${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: _pos.set(CX, 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-fountain-stars', text: why });
      this.game.hud.toast('SHOW OVER', why);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const distSq = dx * dx + dz * dz;
    if (distSq > NEAR * NEAR) {
      if (this.lastVisible !== false) { this.lastVisible = false; this.group.visible = false; }
      return;
    }
    if (this.lastVisible !== true) { this.lastVisible = true; this.group.visible = true; }
    const d = Math.min(dt, 0.05);
    const t = this.game.time;
    const period = this.active ? 8 : 12;
    const phase = (t % period) / period;
    const tri = phase < 0.5 ? phase * 2 : 2 - phase * 2;
    this.angle = -0.65 + tri * 1.3;
    this.armGroup.rotation.y = this.angle;
    if (this.jet) this.jet.scale.y = 2.3 + Math.sin(t * 3) * 0.4;
    this.glowMat.emissiveIntensity = 1.15 + Math.sin(t * 2.4) * 0.55 + (this.active ? 0.35 : 0);
    for (let i = 0; i < N_CUPS; i++) {
      const hit = Math.abs(this.angle - this.cupAngles[i]) < HIT;
      if (hit !== this.cupHit[i]) {
        this.cupHit[i] = hit;
        if (!hit) this.cupShined[i] = false;
        if (this.active) this.refreshRings();
      }
    }
    if (distSq < 120 * 120) this.ped?.update(dt);
    if (this.active) {
      this.left -= d;
      if (this.left <= 0) { this.end(false, 'The 150-second show window closed'); return; }
      this.game.frameBlips.push(this.blip);
      this.setHud(`CUP SHINE ${this.clean}/${GOAL} - ${Math.ceil(this.left)}s${this.hitCup() >= 0 ? ' - CUP ' + (this.hitCup() + 1) + ' HIT!' : ''}`);
    } else this.setHud('');
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    if ((p.x - CX) ** 2 + (p.z - (CZ + 1)) ** 2 > 49) return;
    if (!this.active) {
      (this.game as any).interact?.offer({
        id: 'crown-fountain-stars-start', x: CX, y: 1.2, z: CZ + 1, r: 7, priority: 4,
        label: `Start the star show - ${PAY.petty} dollars, 6 clean shines pays ${PAY.job} dollars`,
        act: () => this.start(),
      });
      this.setHud(`FOUNTAIN OF STARS - ${PAY.petty} dollars, shine only while the jet hits a cup`);
    } else {
      const hit = this.hitCup();
      (this.game as any).interact?.offer({
        id: 'crown-fountain-stars-shine', x: CX, y: 1.2, z: CZ + 1, r: 7, priority: 5,
        label: hit >= 0 ? `SHINE CUP ${hit + 1} - the jet hits it!` : 'Shine - dry! The jet is between cups, -10 s',
        act: () => this.shine(),
      });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, clean: this.clean, left: Math.ceil(this.left), hit: this.hitCup(), angle: this.angle };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const h of this.cupRings) h.remove();
    this.cupRings.length = 0;
    this.restRing?.remove();
    this.restRing = null;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownGeos) g.dispose();
    this.ownGeos.length = 0;
    this.glowMat.dispose();
    delete (this.game as any).crownFountainStars;
  }
}
