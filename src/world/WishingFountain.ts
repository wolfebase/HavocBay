import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mergeGeos, tint, xf } from './Materials';

/** Wishing fountain: toss a coin, the bay grants one of five fates. Three wishes a day, then it runs dry until dawn. */
const HOME_X = -41, HOME_Z = -41; // park-centre show spot; falls back to the nearest free park pad
const JETS = 300;
const MAX_WISHES = 3;
const DUCK_TIME = 60;
const Y0 = 0.2; // park slab top

type WishKind = 'cash' | 'heal' | 'star' | 'taxi' | 'duck';

export class WishingFountain implements System {
  static anchor = { x: HOME_X, z: HOME_Z, r: 90 };
  private game: Game;
  private group = new THREE.Group();
  private ring: InstHandle;
  private cx = HOME_X;
  private cz = HOME_Z;
  private points: THREE.Points | null = null;
  private posAttr: THREE.BufferAttribute | null = null;
  private jetVel = new Float32Array(JETS * 3);
  private jetLife = new Float32Array(JETS);
  private jetSeed = new Float32Array(JETS);
  private col: RAPIER.Collider | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: 0, z: 0, color: '#ffd23f', size: 9 };
  private taxiBlip: Blip = { x: 0, z: 0, color: '#ffe14a', size: 10 };
  private disposed = false;
  private wishesUsed = 0;
  private lastWish = '';
  private burst = 0;
  private duckT = 0;
  private duck: THREE.Group | null = null;
  private duckYaw = 0;
  private taxi: Vehicle | null = null;
  private taxiT = 0;
  private acc = 0;
  private prevH = -1;
  private lastDay = -1e9;

  constructor(game: Game) {
    this.game = game;
    (game as any).wishingFountain = this;
    this.pickPad();
    this.group.name = 'wishing-fountain';
    game.gfx.scene.add(this.group);
    this.build();
    this.buildJets();
    this.ring = inst.add('ring', { x: this.cx, y: Y0 + 0.05, z: this.cz, scale: 4.4, color: 0xffd23f, owner: this.group });
    try {
      this.col = game.world.createCollider(RAPIER.ColliderDesc.cylinder(0.3, 3.1).setTranslation(this.cx, Y0 + 0.3, this.cz));
    } catch { this.col = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  /** Parks.ts puts a generic fountain at every park centre, so use a free quadrant pad of the nearest park. */
  private pickPad() {
    const parks = (this.game.city as any)?.parks as { x: number; z: number; kind: string }[] | undefined;
    let best: { x: number; z: number } | null = null, bd = 60 * 60;
    if (parks) for (const p of parks) {
      if (p.kind === 'central') continue; // lake / monument lots are occupied
      const d = (p.x - HOME_X) ** 2 + (p.z - HOME_Z) ** 2;
      if (d < bd) { bd = d; best = p; }
    }
    if (best) { this.cx = best.x + 15; this.cz = best.z - 15; } // 21 m from the centre fountain, clear of the bench ring
  }

  private build() {
    const stone = 0xcfc4ae, trim = 0xdccf9e, gold = 0xffc83a, water = 0x3fb9d8;
    const parts: THREE.BufferGeometry[] = [
      tint(xf(new THREE.CylinderGeometry(3.1, 3.25, 0.55, 28), 0, 0.28, 0), stone),
      tint(xf(new THREE.TorusGeometry(3.0, 0.22, 8, 36), 0, 0.55, 0, 0, 1, 1, 1, Math.PI / 2), trim),
      tint(xf(new THREE.CircleGeometry(2.85, 28).rotateX(-Math.PI / 2), 0, 0.42, 0), water),
      tint(xf(new THREE.CylinderGeometry(0.55, 0.85, 1.7, 12), 0, 1.3, 0), stone),
      tint(xf(new THREE.CylinderGeometry(1.7, 1.3, 0.28, 20), 0, 2.15, 0), trim),
      tint(xf(new THREE.CylinderGeometry(0.3, 0.45, 1.0, 10), 0, 2.8, 0), stone),
      tint(xf(new THREE.SphereGeometry(0.42, 12, 8), 0, 3.55, 0), gold),
      tint(xf(new THREE.ConeGeometry(0.5, 0.5, 12), 0, 3.95, 0), gold),
    ];
    for (let i = 0; i < 4; i++) { // spouts on the upper tier
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      parts.push(tint(xf(new THREE.CylinderGeometry(0.09, 0.12, 0.7, 8), Math.cos(a) * 1.45, 2.35, Math.sin(a) * 1.45, 0, 1, 1, 1, Math.PI / 2.6), trim));
    }
    const geo = mergeGeos(parts, true);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.25 }));
    mesh.position.set(this.cx, Y0, this.cz);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // gold coin cup on the rim, a little hook for the eye
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.24, 0.22, 12), mats.std({ color: 0xffc83a, roughness: 0.3, metalness: 0.9 }));
    cup.position.set(this.cx + 2.6, Y0 + 0.68, this.cz + 1.4);
    cup.castShadow = false;
    this.group.add(cup);
  }

  private buildJets() {
    const geo = new THREE.BufferGeometry();
    const arr = new Float32Array(JETS * 3);
    for (let i = 0; i < JETS; i++) {
      this.jetSeed[i] = Math.random();
      this.respawn(i, arr, true);
    }
    geo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
    this.posAttr = geo.attributes.position as THREE.BufferAttribute;
    const mat = new THREE.PointsMaterial({ color: 0xbfe8ff, size: 0.18, sizeAttenuation: true, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.points.position.set(this.cx, 0, this.cz);
    this.group.add(this.points);
  }

  private respawn(i: number, arr: Float32Array, scatter = false) {
    const central = this.jetSeed[i] < 0.4;
    const a = Math.random() * Math.PI * 2;
    const r = central ? 0.25 : 1.1 + Math.random() * 1.5;
    const y = central ? Y0 + 3.2 : Y0 + 2.3;
    arr[i * 3] = Math.cos(a) * r; arr[i * 3 + 1] = y; arr[i * 3 + 2] = Math.sin(a) * r;
    const sp = central ? 0.4 + Math.random() * 0.7 : 0.9 + Math.random() * 1.4;
    const vy = central ? 5.2 + Math.random() * 1.8 : 3.6 + Math.random() * 2.2;
    this.jetVel[i * 3] = Math.cos(a) * sp; this.jetVel[i * 3 + 1] = vy; this.jetVel[i * 3 + 2] = Math.sin(a) * sp;
    this.jetLife[i] = scatter ? Math.random() * 0.9 : 0.7 + Math.random() * 0.4;
  }

  private get dry() { return this.wishesUsed >= MAX_WISHES; }

  private toss() {
    if (this.disposed) return;
    if (this.game.dead || this.game.player.vehicle) return;
    if (this.dry) { this.game.hud.toast('FOUNTAIN DRY', 'It refills at dawn'); return; }
    if (this.game.player.cash < PAY.petty) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for a coin`); return; }
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'wishing coin' });
    this.wishesUsed++;
    this.burst = 2.5;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.cx, 1.5, this.cz) });
    (this.game as any).fx?.emit?.('sparks', new THREE.Vector3(this.cx, Y0 + 1.2, this.cz), { count: 24, intensity: 1.4, color: 0xffd23a });
    this.grant();
  }

  private grant() {
    const opts: WishKind[] = ['cash', 'taxi', 'duck'];
    if (this.game.player.health < 100) opts.push('heal');
    if (this.game.wanted.level > 0) opts.push('star');
    const kind = opts[Math.floor(Math.random() * opts.length)];
    this.lastWish = kind;
    if (kind === 'cash') {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'wishing fountain' });
      this.game.hud.toast('THE BAY GIVES', `${PAY.job} dollars found in the fountain`);
    } else if (kind === 'heal') {
      this.game.player.health = Math.min(100, this.game.player.health + 30);
      this.game.hud.toast('THE BAY HEALS', '+30 health');
    } else if (kind === 'star') {
      this.game.wanted.addHeat(-100); // refreshLevel fires wantedChanged -> the wanted cue plays automatically
      if (this.game.wanted.heat < 0) this.game.wanted.addHeat(-this.game.wanted.heat);
      this.game.hud.toast('THE BAY FORGIVES', 'One wanted star washed away');
    } else if (kind === 'taxi') {
      this.grantTaxi();
    } else {
      this.grantDuck();
    }
  }

  private grantTaxi() {
    if (!('taxi' in VEHICLE_SPECS)) { this.grantCashFallback(); return; }
    const pos = new THREE.Vector3(this.cx + 8, 0.9, this.cz + 8);
    const v = this.game.spawnVehicle('taxi', pos, -Math.PI / 4);
    v.input.handbrake = true;
    this.taxi = v; this.taxiT = 120;
    this.game.hud.toast('THE BAY DELIVERS', 'A free taxi, blipped for two minutes');
  }

  private grantCashFallback() {
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'wishing fountain' });
    this.game.hud.toast('THE BAY GIVES', `${PAY.job} dollars found in the fountain`);
  }

  private grantDuck() {
    this.clearDuck();
    const gold = mats.unique({ color: 0xffc83a, roughness: 0.35, metalness: 0.7 });
    const duck = new THREE.Group();
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.34, 12, 8), gold);
    body.scale.set(1.25, 0.85, 1); body.position.y = 0.3;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), gold);
    head.position.set(0.36, 0.62, 0);
    const beak = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.3, 8), mats.std({ color: 0xff7a1a, roughness: 0.5 }));
    beak.rotation.z = -Math.PI / 2; beak.position.set(0.62, 0.58, 0);
    const tail = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.4, 8), gold);
    tail.rotation.z = Math.PI / 3; tail.position.set(-0.42, 0.42, 0);
    duck.add(body, head, beak, tail);
    duck.position.copy(this.game.player.position).add(new THREE.Vector3(1.5, 0, 1.5));
    this.group.add(duck);
    this.duck = duck; this.duckT = DUCK_TIME; this.duckYaw = 0;
    this.game.hud.toast('THE BAY BLUFFS', 'A golden duck follows you for 60 seconds');
  }

  private clearDuck() {
    if (!this.duck) return;
    this.group.remove(this.duck);
    this.duck.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.duck = null;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const pp = this.game.player.position;
    const pd2 = (pp.x - this.cx) ** 2 + (pp.z - this.cz) ** 2;
    const near = pd2 < 600 * 600;
    if (!near) { this.setHud(''); if (this.points) this.points.visible = false; return; }
    if (this.points) this.points.visible = !this.dry;
    this.ring.setColor(this.dry ? 0x777777 : 0xffd23f);
    this.dayCheck(dt);
    if (this.burst > 0) this.burst = Math.max(0, this.burst - dt);
    if (!this.dry) this.animateJets(dt);
    this.updateDuck(dt);
    this.updateTaxi(dt);
    if (pd2 < 45 * 45) {
      this.blip.x = this.cx; this.blip.z = this.cz;
      this.game.frameBlips.push(this.blip);
      this.setHud(this.dry ? 'Wishing fountain - dry until dawn' : `Wishing fountain - ${MAX_WISHES - this.wishesUsed} wish${MAX_WISHES - this.wishesUsed === 1 ? '' : 'es'} left today`);
    } else this.setHud('');
    if (!this.game.dead && !this.game.player.vehicle && pd2 < 25) {
      (this.game as any).interact?.offer({
        id: 'wishing-fountain', x: this.cx, y: 1, z: this.cz, r: 5, priority: 4,
        label: this.dry ? 'Wishing fountain (dry until dawn)' : `Toss a coin - ${PAY.petty} dollars`,
        act: () => this.toss(),
      });
    }
  }

  private dayCheck(dt: number) {
    this.acc += dt; if (this.acc < 1) return;
    this.acc = 0;
    const h = this.game.gfx.timeOfDay;
    if (h >= 6 && this.prevH >= 0 && this.prevH < 6 && this.game.time - this.lastDay > 300) {
      this.lastDay = this.game.time; this.wishesUsed = 0; this.lastWish = '';
    }
    this.prevH = h;
  }

  private animateJets(dt: number) {
    if (!this.posAttr) return;
    const arr = this.posAttr.array as Float32Array;
    const boost = 1 + this.burst * 0.9;
    for (let i = 0; i < JETS; i++) {
      this.jetLife[i] -= dt;
      let y = arr[i * 3 + 1] + this.jetVel[i * 3 + 1] * dt * boost;
      if (this.jetLife[i] <= 0 || y < Y0 + 0.45) { this.respawn(i, arr); continue; }
      this.jetVel[i * 3 + 1] -= 9.8 * dt;
      arr[i * 3] += this.jetVel[i * 3] * dt * boost;
      arr[i * 3 + 1] = y;
      arr[i * 3 + 2] += this.jetVel[i * 3 + 2] * dt * boost;
    }
    this.posAttr.needsUpdate = true;
  }

  private updateDuck(dt: number) {
    if (!this.duck) return;
    this.duckT -= dt;
    if (this.duckT <= 0 || this.disposed) {
      (this.game as any).fx?.emit?.('sparks', this.duck.position.clone().setY(1), { count: 16, intensity: 1.2, color: 0xffd23a });
      this.clearDuck(); return;
    }
    const pp = this.game.player.position;
    const dx = pp.x - this.duck.position.x, dz = pp.z - this.duck.position.z;
    const d = Math.hypot(dx, dz);
    const want = d > 2.2 ? 3.2 : d > 0.8 ? 1.2 : 0;
    if (want > 0 && d > 0.01) {
      this.duck.position.x += (dx / d) * want * dt;
      this.duck.position.z += (dz / d) * want * dt;
      const target = Math.atan2(dx, dz);
      let diff = target - this.duckYaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.duckYaw += diff * Math.min(1, dt * 8);
    }
    this.duck.rotation.y = this.duckYaw;
    this.duck.position.y = Y0 + 0.05 * Math.sin(this.game.time * 6);
  }

  private updateTaxi(dt: number) {
    if (!this.taxi) return;
    this.taxiT -= dt;
    if (this.taxiT <= 0 || this.taxi.destroyed) {
      if (!this.taxi.destroyed && this.game.player.vehicle !== this.taxi) this.game.removeVehicle(this.taxi);
      this.taxi = null; return;
    }
    if (this.game.player.vehicle !== this.taxi) {
      this.taxiBlip.x = this.taxi.position.x; this.taxiBlip.z = this.taxi.position.z;
      this.game.frameBlips.push(this.taxiBlip);
    }
  }

  debug() {
    return { active: !this.disposed && !this.dry, visible: this.group.visible && !!this.points?.visible, wishes: this.wishesUsed, wishesLeft: MAX_WISHES - this.wishesUsed, dry: this.dry, last: this.lastWish || 'none', x: this.cx, z: this.cz };
  }

  dispose() {
    this.disposed = true;
    this.clearDuck();
    if (this.taxi && !this.taxi.destroyed && this.game.player.vehicle !== this.taxi) this.game.removeVehicle(this.taxi);
    this.taxi = null;
    if (this.col) { try { this.game.world.removeCollider(this.col, false); } catch { /* already gone */ } this.col = null; }
    this.ring.remove();
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
      if ((o as THREE.Points).isPoints) { (o as THREE.Points).geometry.dispose(); ((o as THREE.Points).material as THREE.Material).dispose(); }
    });
    delete (this.game as any).wishingFountain;
  }
}
