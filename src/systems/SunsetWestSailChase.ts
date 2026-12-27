/**
 * S4311 - Sunset West Sunset Sail Chase. The plane is the song: a sail only
 * sings while its boat is still planing on the water, so you chase the plane
 * and never the score. Singing on flat water costs 10 s; 6 clean sings bank
 * PAY.gig and a faultless chase clears 25 heat.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -650, CZ = 530, GY = 0; // dry sand, flat, ground y 0
const NEAR = 300, NEED = 6, DURATION = 180, CYCLE = 5.2, PLANE = 2.8;
const RAIL_X = 16; // boat runs CX-16 .. CX+16 along the sand shore
const CORAL = 0xff6a5c, TURQ = 0x2fd8c8, DARK = 0x2b3a42, SAND = 0xe8d0a0, SAIL = 0xfff4d6;
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler();
const _p = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1);

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count, col = new Float32Array(n * 3), c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

export class SunsetWestSailChase implements System {
  static anchor = { x: -650, z: 530, r: 55 };
  private group = new THREE.Group();
  private disposed = false;
  private live = false;
  private clean = 0;
  private faults = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private planing = false;
  private sangThisPlane = false;
  private checkAcc = 0;
  private lastHud = '';
  private hud: HTMLDivElement | null = null;
  private ring: InstHandle | null = null;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private boat: THREE.Mesh | null = null;
  private sailor: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private boatX = CX - RAIL_X;
  private boatDir = 1;
  private lastRingColor = -1;
  private blip: Blip = { x: CX, z: CZ, color: '#ff6a5c', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];

  constructor(private game: Game) {
    (game as any).sunsetWestSailChase = this;
    this.group.name = 'sunset-west-sail-chase';
    game.gfx.scene.add(this.group);
    this.buildRail();
    this.buildBoat();
    this.buildSailor();
    this.ring = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ, scale: 3.5, color: TURQ, owner: this.group });
    props.add(this.group, 'neon', { x: CX - 1, y: GY + 5.2, z: CZ - 6, rotY: -Math.PI / 2, text: 'SAIL', color: CORAL });
    props.add(this.group, 'lamp', { x: CX - 6, y: GY, z: CZ + 6 });
    props.add(this.group, 'floodlight', { x: CX + 7, y: GY, z: CZ + 5, rotY: Math.PI });
    props.add(this.group, 'cones', { x: CX + 6, y: GY, z: CZ - 8, rotY: Math.PI / 2 });
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'sailchase', name: 'SAIL CHASE', glyph: 'S', bg: '#c0392b',
        rows: () => [
          { t: 'Sunset West Sail Chase', s: this.live ? `${this.clean}/${NEED} clean sings - ${this.planing ? 'PLANING - sing now' : 'flat water - wait'}` : `Start a chase for ${PAY.petty} dollars - 6 clean sings pay ${PAY.gig} dollars`, c: '#ff6a5c' },
          { t: this.live ? 'Chase live' : 'Start the chase', s: this.live ? 'Tap to sing only while the boat planes' : 'Sing only while the boat planes', act: () => { if (this.live) this.sing(); else this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private spawnCar() {
    if (this.car) return;
    const v = this.game.spawnVehicle('sedan', new THREE.Vector3(-643, GY + 0.9, CZ + 13), Math.PI / 2, TURQ);
    v.input.handbrake = true;
    this.car = v;
  }

  private buildRail() {
    const parts: THREE.BufferGeometry[] = [];
    const part = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const g = geo.toNonIndexed();
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
      g.translate(x, y, z);
      parts.push(tint(g, hex));
    };
    // plane rail: turquoise guide beam along x, end posts, coral ticks, sand feet
    part(new THREE.BoxGeometry(RAIL_X * 2 + 2, 0.24, 0.3), TURQ, CX, GY + 0.35, CZ - 4);
    part(new THREE.BoxGeometry(0.3, 1.1, 0.3), DARK, CX - RAIL_X - 1, GY + 0.55, CZ - 4);
    part(new THREE.BoxGeometry(0.3, 1.1, 0.3), DARK, CX + RAIL_X + 1, GY + 0.55, CZ - 4);
    part(new THREE.BoxGeometry(1.1, 0.9, 1.1), DARK, CX - RAIL_X - 1, GY + 0.45, CZ - 4);
    part(new THREE.BoxGeometry(1.1, 0.9, 1.1), DARK, CX + RAIL_X + 1, GY + 0.45, CZ - 4);
    for (let i = 0; i < 7; i++) part(new THREE.BoxGeometry(0.16, 0.1, 1.2), CORAL, CX - RAIL_X + i * (RAIL_X * 2) / 6, GY + 0.5, CZ - 4);
    // shore mast: coral tower the sail talks to, with a sand base
    part(new THREE.BoxGeometry(0.34, 9, 0.34), CORAL, CX - 3, GY + 4.5, CZ - 8.5);
    part(new THREE.BoxGeometry(0.34, 9, 0.34), CORAL, CX + 3, GY + 4.5, CZ - 8.5);
    part(new THREE.BoxGeometry(6.6, 0.24, 0.24), CORAL, CX, GY + 8.7, CZ - 8.5);
    part(new THREE.CylinderGeometry(1.6, 1.9, 0.3, 12), SAND, CX, GY + 0.15, CZ - 8.5);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.25 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // chase lamp: one unique emissive material, coral while planing
    const lampGeo = new THREE.SphereGeometry(0.36, 12, 10);
    this.myGeos.push(lampGeo);
    this.lampMat = mats.unique({ color: 0x0c2a30, emissive: TURQ, emissiveIntensity: 1.4, roughness: 0.4 });
    this.myMats.push(this.lampMat);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX, GY + 9.1, CZ - 8.5);
    lamp.castShadow = false;
    this.group.add(lamp);
  }

  private buildBoat() {
    const parts: THREE.BufferGeometry[] = [];
    const part = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const g = geo.toNonIndexed();
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
      g.translate(x, y, z);
      parts.push(tint(g, hex));
    };
    // hull along +x: turquoise hull, coral trim, sand deck
    part(new THREE.BoxGeometry(3.6, 0.5, 1.4), TURQ, 0, 0.35, 0);
    part(new THREE.BoxGeometry(3.8, 0.14, 1.5), CORAL, 0, 0.62, 0);
    part(new THREE.BoxGeometry(2.6, 0.12, 1.1), SAND, 0, 0.7, 0);
    part(new THREE.ConeGeometry(0.7, 1.1, 4), TURQ, 2.3, 0.35, 0, 0, Math.PI / 4, Math.PI / 2);
    // mast + boom, cream sail as a triangle prism built from a box and a fin
    part(new THREE.CylinderGeometry(0.07, 0.09, 4.6, 8), DARK, 0.2, 2.6, 0);
    part(new THREE.BoxGeometry(2.4, 0.08, 0.08), DARK, 0.4, 0.85, 0);
    part(new THREE.BoxGeometry(2.1, 2.6, 0.05), SAIL, 1.15, 2.5, 0);
    part(new THREE.BoxGeometry(0.9, 2.6, 0.05), CORAL, -0.5, 2.5, 0);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    this.boat = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.2 }));
    this.boat.castShadow = false;
    this.boat.visible = false;
    this.boat.position.set(this.boatX, GY, CZ - 2);
    this.group.add(this.boat);
  }

  private buildSailor() {
    const m = new CharacterModel(MODELS['man']);
    m.applyLook(randomLook('beach', false, () => 0.3));
    m.object.position.set(CX - 1, GY, CZ + 3);
    m.object.rotation.y = Math.PI;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.sailor = m;
  }

  busy(): boolean { return this.live; }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'sunset west sail chase')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.live = true;
    this.clean = 0; this.faults = 0;
    this.elapsed = 0; this.timeLeft = DURATION;
    this.planing = false; this.sangThisPlane = false; this.checkAcc = 0;
    this.boatX = CX - RAIL_X; this.boatDir = 1;
    if (this.boat) this.boat.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-west-sail-chase', text: `Sail chase: 6 clean sings pay ${PAY.gig} dollars` });
    this.game.hud.toast('SAIL CHASE', 'Sing only while the boat planes');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: { x: CX, y: 1, z: CZ } }); } catch { /* optional */ }
  }

  stop(banked: boolean) {
    if (!this.live) return;
    this.live = false; this.planing = false;
    if (this.boat) this.boat.visible = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: banked ? 'pass' : 'fail', id: 'sunset-west-sail-chase', text: banked ? `Chase banked - +${PAY.gig} dollars` : `Chase over - ${this.clean}/${NEED} clean sings` });
  }

  private sing() {
    if (!this.live || this.disposed) return;
    if (this.planing && !this.sangThisPlane) {
      this.sangThisPlane = true;
      this.clean++;
      this.game.hud.toast(`CLEAN SONG ${this.clean}/${NEED}`, 'Won on the plane');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: { x: CX, y: 1, z: CZ } }); } catch { /* optional */ }
      if (this.clean >= NEED) this.bank();
    } else if (!this.planing) {
      this.faults++;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('FLAT WATER', '-10 s - sing only while it planes');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: { x: CX, y: 1, z: CZ } }); } catch { /* optional */ }
    }
  }

  private bank() {
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'sunset west sail chase - 6 clean sings' });
    if (this.faults === 0 && this.game.wanted.heat > 0) {
      this.game.wanted.heat = Math.max(0, this.game.wanted.heat - 25);
      this.game.wanted.addHeat(0); // refresh star level
      this.game.hud.toast('CHASE BANKED', `+${PAY.gig} dollars - 25 heat cleared`);
    } else {
      this.game.hud.toast('CHASE BANKED', `+${PAY.gig} dollars`);
    }
    this.stop(true);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dxc = cam.x - CX, dzc = cam.z - CZ;
    this.group.visible = dxc * dxc + dzc * dzc <= NEAR * NEAR;
    if (!this.group.visible) return;
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 6400) this.game.frameBlips.push(this.blip);
    if (this.live) {
      this.elapsed += d;
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.game.hud.toast('CHASE OVER', `${this.clean}/${NEED} clean sings`); this.stop(false); return; }
      // plane check at 10 Hz only while live
      this.checkAcc += d;
      if (this.checkAcc >= 0.1) {
        this.checkAcc = 0;
        const wasPlaning = this.planing;
        this.planing = (this.elapsed % CYCLE) < PLANE;
        if (this.planing && !wasPlaning) this.sangThisPlane = false;
      }
      // boat runs the rail: fast and riding high on the plane, slow and flat after
      const speed = this.planing ? 9 : 2.5;
      this.boatX += this.boatDir * speed * d;
      if (this.boatX > CX + RAIL_X) { this.boatX = CX + RAIL_X; this.boatDir = -1; }
      if (this.boatX < CX - RAIL_X) { this.boatX = CX - RAIL_X; this.boatDir = 1; }
      if (this.boat) {
        this.boat.position.set(this.boatX, GY + (this.planing ? 0.35 : 0.1), CZ - 2);
        this.boat.rotation.set(0, this.boatDir > 0 ? 0 : Math.PI, this.planing ? 0.06 * this.boatDir : 0.01);
      }
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 121) {
        (this.game as any).interact?.offer({
          id: 'sunset-west-sail-chase-sing', x: CX, y: 1, z: CZ, r: 11, priority: 6,
          label: this.planing ? (this.sangThisPlane ? 'Planing - song sung' : 'Sing on the plane - clean') : 'Sing on flat water -10 s',
          act: () => this.sing(),
        });
        this.setHud(`SAIL CHASE ${this.clean}/${NEED} - ${this.planing ? 'SING NOW' : 'FLAT - WAIT'} - ${Math.ceil(this.timeLeft)}s`);
      } else this.setHud('');
    } else {
      if (this.boat && this.boat.visible) this.boat.visible = false;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'sunset-west-sail-chase', x: CX, y: 1, z: CZ, r: 8, priority: 5,
          label: `Start the sail chase - ${PAY.petty} dollars, 6 clean sings pay ${PAY.gig} dollars`,
          act: () => this.start(),
        });
        this.setHud(`Sail chase - 6 clean sings pay ${PAY.gig} dollars`);
      } else this.setHud('');
    }
    const wantRing = this.live ? (this.planing ? CORAL : DARK) : TURQ;
    if (this.ring && wantRing !== this.lastRingColor) { this.ring.setColor(wantRing); this.lastRingColor = wantRing; }
    if (this.lampMat) {
      if (this.lampMat.emissive.getHex() !== (this.planing ? CORAL : TURQ)) this.lampMat.emissive.setHex(this.planing ? CORAL : TURQ);
      this.lampMat.emissiveIntensity = this.planing ? 1.6 + Math.sin(this.game.time * 10) * 0.7 : 1.1 + Math.sin(this.game.time * 3) * 0.25;
    }
    if (dxc * dxc + dzc * dzc < 120 * 120 && this.sailor) this.sailor.update(d);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, clean: this.clean, planing: this.planing, timeLeft: Math.ceil(this.timeLeft), boatX: Math.round(this.boatX) };
  }

  dispose() {
    this.disposed = true;
    this.live = false; this.planing = false;
    this.ring?.remove(); this.ring = null;
    this.hud?.remove(); this.hud = null;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    for (const m of this.myMats) m.dispose();
    this.myMats.length = 0;
    this.lampMat = null; this.boat = null; this.sailor = null;
    delete (this.game as any).sunsetWestSailChase;
  }
}
