import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 153, CZ = 103;
const WAR_TIME = 120, HOLD = 1, GOAL = 6, DRY_COST = 10, NEAR = 300;
const STEAM_PERIOD = 4, STEAM_RISE = 3; // 3 s rising, 1 s dry: the steam is the score
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _v = new THREE.Vector3(), _s = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, a = new Float32Array(n * 3), c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class FoodCartWar implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private steam!: InstBatch;
  private lampMat = mats.unique({ color: 0xfff0c8, emissive: 0xffb54d, emissiveIntensity: 1, roughness: 0.7 });
  private vendor: CharacterModel | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb54d', size: 9 };
  private war = false;
  private strikes = 0;
  private timeLeft = 0;
  private steamT = 0;
  private steamRising = true;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).foodCartWar = this;
    this.group.name = 'food-cart-war';
    this.game.gfx.scene.add(this.group);
    this.buildCart();
    props.add(this.group, 'neon', { x: 154.6, y: 3.4, z: CZ, rotY: Math.PI / 2, text: 'FOOD', color: 0xffa63d });
    props.add(this.group, 'lamp', { x: 151, z: 108, color: 0xffc27a });
    props.add(this.group, 'floodlight', { x: 155, z: 98, rotY: Math.PI / 2, color: 0xffd27a });
    props.add(this.group, 'stall', { x: 150.5, z: 97, rotY: Math.PI / 2, text: 'SKEWERS', color: 0xd9702f });
    props.add(this.group, 'sign', { x: 154.8, z: 108.5, rotY: Math.PI / 2, text: 'STEAM', color: 0xd97a2b });
    props.add(this.group, 'cones', { x: 154.5, z: 109.5, rotY: Math.PI / 2, color: 0xd94f2a });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffb54d, owner: this.group });
    this.steam = inst.batch('sphere', 6, { owner: this.group, color: 0xe8e2d6 });
    this.spawnVendor();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endWar(false, 'busted'); });
  }

  private buildCart() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      if (g.index) g = g.toNonIndexed();
      g.deleteAttribute('uv');
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
      g.translate(x, y, z);
      parts.push(tint(g, hex));
    };
    const AMBER = 0xd97a2b, CREAM = 0xefe4cc, STEEL = 0x8c9096, IRON = 0x2b2e33, DARK = 0x3a2a1c;
    // painted body, foot, trim and serving counter (long axis along z, front faces the x = 164 street)
    add(new THREE.BoxGeometry(1.6, 1.05, 3.2), AMBER, 0, 0.78, 0);
    add(new THREE.BoxGeometry(1.7, 0.22, 3.35), DARK, 0, 0.18, 0);
    add(new THREE.BoxGeometry(1.72, 0.14, 3.42), CREAM, 0, 1.28, 0);
    add(new THREE.BoxGeometry(1.85, 0.09, 3.55), STEEL, 0, 1.38, 0);
    add(new THREE.BoxGeometry(0.06, 0.62, 2.2), CREAM, 0.82, 0.9, 0);
    add(new THREE.BoxGeometry(0.08, 0.9, 0.9), DARK, 0.84, 0.95, -1.15);
    // grill with grate bars and ember bed, pots and chimney on the counter
    add(new THREE.BoxGeometry(1.05, 0.22, 2.2), IRON, 0.1, 1.52, 0);
    for (let i = 0; i < 6; i++) add(new THREE.BoxGeometry(0.9, 0.05, 0.06), STEEL, 0.12, 1.66, -0.95 + i * 0.38);
    add(new THREE.BoxGeometry(0.7, 0.07, 1.6), 0xff5a1a, 0.1, 1.64, 0);
    add(new THREE.CylinderGeometry(0.3, 0.3, 0.42, 14), STEEL, -0.35, 1.62, -1.25);
    add(new THREE.CylinderGeometry(0.32, 0.32, 0.06, 14), CREAM, -0.35, 1.85, -1.25);
    add(new THREE.CylinderGeometry(0.26, 0.26, 0.36, 14), STEEL, -0.35, 1.6, 1.25);
    add(new THREE.CylinderGeometry(0.16, 0.2, 0.7, 12), STEEL, -0.45, 1.75, 0);
    add(new THREE.CylinderGeometry(0.13, 0.13, 0.55, 10), IRON, -0.45, 2.2, 0);
    // striped canopy: six alternating panels on four posts, scalloped front edge
    for (let i = 0; i < 6; i++) add(new THREE.BoxGeometry(1.95, 0.06, 0.52), i % 2 ? CREAM : AMBER, 0, 2.62, -1.35 + i * 0.54, 0.08);
    for (let i = 0; i < 6; i++) add(new THREE.BoxGeometry(0.06, 0.14, 0.48), i % 2 ? AMBER : CREAM, 0.95, 2.5, -1.35 + i * 0.54, 0.08);
    for (const dx of [-0.85, 0.85]) for (const dz of [-1.35, 1.35]) add(new THREE.CylinderGeometry(0.045, 0.045, 1.3, 8), STEEL, dx, 2.0, dz);
    // two spoked wheels on the sides, axle along x
    for (const dz of [-1.15, 1.15]) {
      add(new THREE.TorusGeometry(0.45, 0.05, 8, 20), IRON, 0.86, 0.45, dz, 0, Math.PI / 2);
      add(new THREE.CylinderGeometry(0.09, 0.09, 0.14, 8), STEEL, 0.86, 0.45, dz, 0, 0, Math.PI / 2);
      for (let k = 0; k < 6; k++) { const a = (k / 6) * Math.PI * 2; add(new THREE.CylinderGeometry(0.025, 0.025, 0.42, 6), STEEL, 0.86, 0.45 + Math.sin(a) * 0.23, dz + Math.cos(a) * 0.23, a); }
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.position.set(CX, 0, CZ);
      this.group.add(mesh);
    }
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 10), this.lampMat);
    lamp.scale.set(1, 1.15, 1); lamp.position.set(CX + 0.75, 2.15, CZ + 1.3);
    this.group.add(lamp);
  }

  private spawnVendor() {
    const m = new CharacterModel(MODELS.woman);
    m.applyLook(randomLook('worker', true, () => 0.31));
    m.object.position.set(CX - 0.4, 0, CZ - 1.2); m.object.rotation.y = Math.PI / 2;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.vendor = m;
  }

  private startWar() {
    if (this.war || this.game.player.vehicle || this.game.dead) return;
    this.war = true; this.strikes = 0; this.timeLeft = WAR_TIME;
    this.game.bus.emit('mission', { kind: 'start', id: 'food-cart-war', text: 'Strike the steam 6 times before it runs out' });
    this.game.hud.toast('STEAM STRIKE', `120 seconds - strike only while steam rises, ${GOAL} strikes to win`);
    this.playSound();
  }

  private strike() {
    if (!this.war) return;
    if (this.steamRising) {
      this.strikes++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'steam strike' });
      this.game.hud.toast('STEAM STRIKE', `+${PAY.petty} dollars  ${this.strikes}/${GOAL}`);
      this.playSound();
      if (this.strikes >= GOAL) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'food cart war won' });
        this.endWar(true, 'won');
      }
    } else {
      this.timeLeft -= DRY_COST;
      this.game.hud.toast('DRY STRIKE', `No steam - ${DRY_COST} seconds lost`);
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.endWar(false, 'time'); }
    }
  }

  private endWar(ok: boolean, why: string) {
    if (!this.war) return;
    this.war = false;
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'food-cart-war' });
      this.game.hud.toast('CART WAR WON', `6 steam strikes - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'food-cart-war' });
      if (why === 'time') this.game.hud.toast('TIME UP', 'The steam faded before 6 strikes');
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private playSound() {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  busy(): boolean { return this.war; }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = near;
    if (!near) { if (!this.war) this.setHud(''); return; }
    // steam cycle: rising puffs climb and swell, dry puffs collapse back to the grill
    this.steamT += dt;
    const ph = this.steamT % STEAM_PERIOD;
    this.steamRising = ph < STEAM_RISE;
    for (let i = 0; i < 6; i++) {
      const p = (ph / STEAM_RISE + i / 6) % 1;
      const rise = this.steamRising ? p : Math.max(0, 1 - (ph - STEAM_RISE));
      const y = 1.75 + rise * 2.1, sc = this.steamRising ? 0.16 + p * 0.42 : Math.max(0.05, 0.4 - (ph - STEAM_RISE) * 0.4);
      _v.set(CX + 0.15 + Math.sin(i * 2.1 + this.steamT * 1.7) * 0.14 + rise * 0.25, y, CZ + Math.sin(i * 1.3) * 0.25);
      _s.set(sc, sc * 1.25, sc);
      _m.compose(_v, _q.identity(), _s);
      this.steam.setMatrixAt(i, _m);
    }
    this.lampMat.emissiveIntensity = 0.7 + Math.sin(this.steamT * 3.2) * 0.35 + (this.steamRising ? 0.35 : 0);
    if (this.vendor && Math.hypot(cam.x - CX, cam.z - CZ) < 120) this.vendor.update(dt);
    const p = this.game.player.position;
    const nearCart = Math.hypot(p.x - CX, p.z - CZ) < 6;
    if (!this.war) {
      if (nearCart) {
        if (!this.game.player.vehicle && !this.game.dead) {
          (this.game as any).interact?.offer({
            id: 'food-cart-war-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
            label: `Start steam strike - ${GOAL} strikes win ${PAY.job} dollars`,
            act: () => this.startWar(),
          });
        }
        this.setHud('Steam Cart War - start at the grill');
      } else this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.endWar(false, 'time'); return; }
    this.game.frameBlips.push(this.blip);
    const pulse = this.steamRising ? 3 + Math.sin(this.steamT * 4) * 0.3 : 3;
    this.ring.set(CX, 0.06, CZ, pulse);
    this.ring.setColor(this.steamRising ? 0x7dff8a : 0xffb54d);
    if (!this.game.player.vehicle && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'food-cart-war-strike', x: CX, y: 1, z: CZ, r: 4, priority: 5, hold: HOLD,
        label: `Hold to strike the steam - ${this.steamRising ? 'steam rising' : 'steam dry'}`,
        act: () => this.strike(),
      });
    }
    const secs = Math.ceil(this.timeLeft);
    this.setHud(`STEAM ${this.steamRising ? 'RISING' : 'DRY'}  strikes ${this.strikes}/${GOAL}  ${secs}s`);
  }

  debug() {
    return { active: this.war, visible: this.group.visible, strikes: this.strikes, timeLeft: Math.max(0, Math.round(this.timeLeft)), steamRising: this.steamRising };
  }

  dispose() {
    this.disposed = true;
    this.war = false;
    if (this.vendor) { this.vendor.object.removeFromParent(); this.vendor = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ring.remove();
    this.steam.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).foodCartWar;
  }
}
