/**
 * S3861 Crowd Ripple - the surge rebuild.
 * The fun is: the surge is the wave. The ripple only reaches the back row
 * while the front surges, so you ride the surge, not a crowd list.
 * One steel crowd front on the pavement east of street x = -164, at
 * (-152, 100), ground y 0: a steel barricade front with an amber RIPPLE
 * neon sign, 8 crowd peds in two rows and a real parked car at the kerb.
 * One moving thing: the surge, front row lurching to the street while the
 * back row follows late, driven by one unique emissive amber material.
 * The Surge Ride: one offer starts a 120-second show for PAY.petty, hold
 * 1 s to ride only while the front surges; a flat-crowd ride costs 10 s;
 * 6 surge rides pay PAY.job, 2 rides bank the entry back. At rest only the
 * RIPPLE sign and one ring of at most 3 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -152;
const CZ = 100;
const FRONT_X = -154.4; // front row, kerb side
const BACK_X = -152.2; // back row, pavement side
const NEAR = 300;
const SHOW_S = 120;
const CYCLE = 8; // seconds: 3.5 s surge, 4.5 s flat
const SURGE_S = 3.5;
const PARKED = new THREE.Vector3(-157, 0.9, 88);

const _v = new THREE.Vector3();

interface Ped { model: CharacterModel; hx: number; hz: number; front: boolean; surge: boolean; phase: number }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export class CrowdRipple implements System {
  static anchor = { x: CX, z: CZ, r: 30 };

  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private rides = 0;
  private phase = 0; // surge cycle clock
  private surgeAmt = 0; // 0 flat .. 1 full surge (front row)
  private peds: Ped[] = [];
  private ring: InstHandle | null = null;
  private lampMesh: THREE.Mesh | null = null;
  private surgeMat: THREE.MeshStandardMaterial;
  private ownMats: THREE.Material[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private lastRing = -1;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb020', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).crowdRipple = this;
    this.group.name = 'crowd-ripple';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.surgeMat = mats.unique({ color: 0x4a2a00, emissive: 0xffb020, emissiveIntensity: 0.4, roughness: 0.5 });
    this.buildFront();
    this.buildProps();
    this.makePeds();
    this.ring = inst.add('ring', { x: CX - 1, y: 0.05, z: CZ, scale: 2.6, color: 0xffb020, owner: this.group });
    this.spawnCar();
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.hud.style.display = 'none';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endShow(false, 'You went down mid-show'); });
  }

  private buildFront(): void {
    // One merged steel front: posts, two rails, a dark foot and a glass panel strip.
    const steel: THREE.BufferGeometry[] = [];
    const glass: THREE.BufferGeometry[] = [];
    const z0 = CZ - 8, z1 = CZ + 8;
    for (let i = 0; i <= 6; i++) {
      const g = new THREE.BoxGeometry(0.16, 1.25, 0.16).toNonIndexed();
      g.translate(FRONT_X - 0.3, 0.62, z0 + (i / 6) * (z1 - z0));
      steel.push(tint(g, 0x9aa3ad));
    }
    for (const y of [0.55, 1.1]) {
      const g = new THREE.BoxGeometry(0.12, 0.14, z1 - z0 + 0.3).toNonIndexed();
      g.translate(FRONT_X - 0.3, y, CZ);
      steel.push(tint(g, 0x6d767f));
    }
    const foot = new THREE.BoxGeometry(0.5, 0.12, z1 - z0 + 0.4).toNonIndexed();
    foot.translate(FRONT_X - 0.3, 0.06, CZ);
    steel.push(tint(foot, 0x3a4046));
    const brace = new THREE.BoxGeometry(0.1, 0.1, z1 - z0).toNonIndexed();
    brace.rotateZ(0.5); brace.translate(FRONT_X - 0.3, 0.32, CZ);
    steel.push(tint(brace, 0x848e98));
    for (const z of [CZ - 4.5, CZ + 4.5]) {
      const g = new THREE.BoxGeometry(0.08, 1.7, 3.6).toNonIndexed();
      g.translate(FRONT_X - 0.3, 1.55, z);
      glass.push(g);
    }
    const geo = mergeGeometries(steel, false);
    steel.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const steelMat = mats.unique({ vertexColors: true, metalness: 0.7, roughness: 0.35 });
      this.ownMats.push(steelMat);
      const mesh = new THREE.Mesh(geo, steelMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const ggeo = mergeGeometries(glass, false);
    glass.forEach((g) => g.dispose());
    if (ggeo) {
      this.geos.push(ggeo);
      const glassMat = mats.unique({ color: 0x2e4a5e, metalness: 0.9, roughness: 0.15, emissive: 0xffb020, emissiveIntensity: 0.06 });
      this.ownMats.push(glassMat);
      const mesh = new THREE.Mesh(ggeo, glassMat);
      mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // The ripple lamp: one strip on the front, on the surge material only.
    const lampGeo = new THREE.BoxGeometry(0.1, 0.18, z1 - z0 + 0.3).toNonIndexed();
    lampGeo.translate(FRONT_X - 0.38, 1.28, CZ);
    this.geos.push(lampGeo);
    this.lampMesh = new THREE.Mesh(lampGeo, this.surgeMat);
    this.lampMesh.castShadow = false;
    this.lampMesh.matrixAutoUpdate = false;
    this.lampMesh.updateMatrix();
    this.group.add(this.lampMesh);
  }

  private buildProps(): void {
    // At most 6 PropKit props; the neon is the one thing visible at rest.
    props.add(this.group, 'neon', { x: CX - 1.5, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'RIPPLE', color: 0xffb020 });
    props.add(this.group, 'floodlight', { x: CX - 1, z: CZ - 9.5, rotY: -Math.PI / 2, color: 0xffb020 });
    props.add(this.group, 'lamp', { x: CX - 1, z: CZ + 9.5, color: 0xffe9a8 });
    props.add(this.group, 'stall', { x: CX - 0.5, z: CZ - 6.5, rotY: -Math.PI / 2, text: 'SURGE\nFRONT', color: 0xffb020 });
    props.add(this.group, 'sign', { x: CX - 0.5, z: CZ + 11.5, rotY: -Math.PI / 2, text: 'RIDE\nTHE SURGE', color: 0xffb020 });
    props.add(this.group, 'cones', { x: CX - 2.5, z: CZ + 12.5, rotY: Math.PI / 2, color: 0xff7a1a });
  }

  private makePeds(): void {
    const frontZ = [CZ - 6, CZ - 2, CZ + 2, CZ + 6];
    const backZ = [CZ - 4, CZ, CZ + 4, CZ + 8];
    let n = 0;
    for (const front of [true, false]) {
      for (const z of front ? frontZ : backZ) {
        const x = front ? FRONT_X : BACK_X;
        const model = new CharacterModel(MODELS[n % 2 ? 'woman' : 'man']);
        model.applyLook(randomLook('casual', n % 2 === 1, () => 0.15 + n * 0.07));
        model.object.position.set(x, 0, z);
        model.object.rotation.y = -Math.PI / 2; // face the street, west
        model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
        this.group.add(model.object);
        this.peds.push({ model, hx: x, hz: z, front, surge: false, phase: n * 1.7 });
        n++;
      }
    }
  }

  private spawnCar(): void {
    try {
      const v = this.game.spawnVehicle('sedan', PARKED.clone(), Math.PI / 2, 0xffb020);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private sound(vol: number): void {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: vol }); } catch { /* no audio */ }
  }

  private onFoot(): boolean { return !this.game.player.vehicle && !this.game.dead; }

  private offer(o: { id: string; x: number; y: number; z: number; r: number; priority: number; label: string; hold?: number; act: () => void }): void {
    try {
      const inter = (this.game as any).interact;
      if (inter && typeof inter.offer === 'function') inter.offer(o);
    } catch { /* interact optional */ }
  }

  start(): void {
    if (this.active || this.game.dead || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'crowd ripple surge show')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the show`);
      return;
    }
    this.active = true;
    this.timeLeft = SHOW_S;
    this.rides = 0;
    this.phase = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'crowd-ripple', text: `Surge show - ride the front, ${SHOW_S}s` });
    this.game.hud.toast('SURGE SHOW', `Ride the front while it surges. Flat rides cost 10 seconds. 6 surge rides bank ${PAY.job} dollars.`);
    this.sound(0.5);
  }

  stop(): void { if (this.active) this.endShow(false, 'Show called off'); }

  private ride(): void {
    if (!this.active) return;
    if (this.surgeAmt > 0.5) {
      this.rides++;
      this.sound(0.6);
      this.game.hud.toast(this.rides >= 6 ? 'SIX SURGES' : `SURGE RIDE ${this.rides}/6`, this.rides >= 6 ? 'The show is bankable now - bank it!' : 'You rode the surge');
      try { (this.game as any).pedestrians?.scare?.(_v.set(CX, 1, CZ), 14); } catch { /* city peds optional */ }
    } else {
      this.timeLeft -= 10;
      this.sound(0.3);
      this.game.hud.toast('FLAT CROWD', 'No surge - minus 10 seconds. Wait for the front to surge.');
    }
  }

  private endShow(pay: boolean, msg: string): void {
    if (!this.active) return;
    this.active = false;
    let pot = 0;
    if (pay) pot = this.rides >= 6 ? PAY.job : this.rides >= 2 ? PAY.petty : 0;
    if (pot > 0) { try { this.game.bus.emit('cash', { amount: pot, reason: 'surge show' }); } catch { /* cash optional */ } }
    this.game.bus.emit('mission', { kind: pot > 0 ? 'pass' : 'fail', id: 'crowd-ripple' });
    this.game.hud.toast(pot > 0 ? 'BANKED' : 'SHOW OVER', pot > 0 ? `${msg} (+${pot} dollars)` : msg);
    this.setHud('');
    this.sound(pot > 0 ? 0.6 : 0.35);
  }

  /** Surge wave: front row surges, back row ripples late and weaker. */
  private stepSurge(dt: number): void {
    this.phase += dt;
    if (this.phase >= CYCLE) this.phase -= CYCLE;
    const target = this.phase < SURGE_S ? Math.sin((this.phase / SURGE_S) * Math.PI) : 0;
    this.surgeAmt += (target - this.surgeAmt) * Math.min(1, dt * 6);
    this.surgeMat.emissiveIntensity = 0.35 + this.surgeAmt * 2.1 + (this.active ? Math.sin(this.phase * 9) * 0.25 * this.surgeAmt : 0);
    if (this.ring) {
      const s = Math.round((2.6 + this.surgeAmt * 0.4) * 100) / 100; // never over 3 m
      if (s !== this.lastRing) { this.lastRing = s; this.ring.set(CX - 1, 0.05, CZ, s); }
    }
    for (const p of this.peds) {
      const delay = p.front ? 0 : 0.9;
      const back = this.phase - delay;
      const backAmt = back >= 0 && back < SURGE_S ? Math.sin((back / SURGE_S) * Math.PI) * 0.35 : 0;
      const off = p.front ? -this.surgeAmt * 0.45 : -backAmt * 0.45;
      const wantSurge = (p.front ? this.surgeAmt : backAmt) > 0.15;
      if (wantSurge !== p.surge) {
        p.surge = wantSurge;
        p.model.locomote(wantSurge ? 1.3 : 0);
      }
      p.model.object.position.set(p.hx + off, 0, p.hz + Math.sin(this.game.time * 0.6 + p.phase) * 0.05);
      p.model.object.rotation.y = -Math.PI / 2;
      p.model.update(dt);
    }
  }

  update(dt: number): void {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (far && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.stepSurge(Math.min(dt, 0.05));
    const p = this.game.player.position;
    const nearFront = (p.x - (CX - 1)) ** 2 + (p.z - CZ) ** 2 < 36;
    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.endShow(true, 'Time up - the show banks'); return; }
      this.game.frameBlips.push(this.blip);
      if (this.onFoot() && nearFront) {
        this.offer({
          id: 'crowd-ripple-ride', x: CX - 1, y: 1, z: CZ, r: 6, priority: 7, hold: 1,
          label: this.surgeAmt > 0.5 ? 'RIDE THE SURGE' : 'RIDE THE FLAT CROWD - costs 10 seconds',
          act: () => this.ride(),
        });
        if (this.rides >= 2) {
          this.offer({
            id: 'crowd-ripple-bank', x: CX - 1, y: 1, z: CZ, r: 6, priority: 6,
            label: `BANK THE SHOW - ${this.rides} surge rides`, act: () => this.endShow(true, `Banked with ${this.rides} surge rides`),
          });
        }
      }
      const t = Math.max(0, Math.ceil(this.timeLeft));
      this.setHud(`SURGE SHOW ${t}s - rides ${this.rides}/6 - ${this.surgeAmt > 0.5 ? 'FRONT SURGING - RIDE NOW' : 'wait for the surge'}`);
      return;
    }
    if (this.onFoot() && nearFront) {
      this.offer({
        id: 'crowd-ripple-start', x: CX - 1, y: 1, z: CZ, r: 6, priority: 5, hold: 1,
        label: `Start the Surge Show - ${PAY.petty} dollars, ${SHOW_S} seconds`, act: () => this.start(),
      });
      this.setHud('SURGE SHOW - ride the front while it surges. 6 surge rides bank job pay.');
    } else this.setHud('');
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, rides: this.rides, surging: this.surgeAmt > 0.5, surgeAmt: Math.round(this.surgeAmt * 100) / 100, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), peds: this.peds.length, car: !!this.car };
  }

  dispose(): void {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.ring?.remove();
    this.ring = null;
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    for (const m of this.ownMats) m.dispose();
    this.ownMats.length = 0;
    this.surgeMat.dispose();
    this.peds.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).crowdRipple;
  }
}
