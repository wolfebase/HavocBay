// clearing: 60
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = -350, CZ = -1400;
const GY_FALLBACK = 52.1;
const NEAR = 300;
const RUN_T = 180;
const CYCLE = 12;
const RISE = 7;
const NEED = 6;
const LIFT_S = 1.6;
const _c = new THREE.Color();

function tinted(geo: THREE.BufferGeometry, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  g.translate(x, y, z);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  _c.set(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) =>
  tinted(new THREE.BoxGeometry(w, h, d), x, y, z, hex);
const cyl = (rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number) =>
  tinted(new THREE.CylinderGeometry(rt, rb, h, 10), x, y, z, hex);

interface Lantern { mesh: THREE.Mesh; state: number; t: number; x: number; z: number; }

export class NorthForestSkyLanternBank implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private ring: InstHandle | null = null;
  private lampMat = mats.unique({ color: 0x442200, emissive: 0xffc23e, emissiveIntensity: 1.4 });
  private keeper: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private gy = GY_FALLBACK;
  private live = false;
  private elapsed = 0;
  private left = RUN_T;
  private lifted = 0;
  private bad = 0;
  private rising = true;
  private checkAcc = 0;
  private lastRising: boolean | null = null;
  private lanterns: Lantern[] = [];
  private lanternMat = mats.basic({ color: 0xffd9a0 });
  private lanternCore = mats.basic({ color: 0xffb347 });

  constructor(private game: Game) {
    (game as any).northForestSkyLanternBank = this;
    this.group.name = 'north-forest-sky-lantern-bank';
    game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      const h = this.game.city.heightAt(CX, CZ);
      if (Number.isFinite(h)) this.gy = h;
    } catch { /* keep fallback */ }
    this.build();
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'lanternbank', name: 'LANTERNS', glyph: 'L', bg: '#b5541f',
      rows: () => [
        { t: 'Sky Lantern Bank', s: this.live ? `${this.lifted}/${NEED} lifted - ${Math.ceil(this.left)}s left` : `${PAY.petty} dollars entry, 6 lifts pay ${PAY.gig} dollars`, act: () => { if (!this.live) this.start(); } },
      ],
    });
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private merged(parts: THREE.BufferGeometry[], parent: THREE.Object3D) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.userData.noBatch = true;
    parent.add(mesh);
  }

  private build() {
    const gy = this.gy;
    const frame: THREE.BufferGeometry[] = [];
    // stone bases and rust posts of the bank frame
    for (const ox of [-4.4, 4.4]) {
      frame.push(box(1.6, 0.7, 1.6, CX + ox, gy + 0.35, CZ - 3, 0x7a7d76));
      frame.push(box(0.45, 4.2, 0.45, CX + ox, gy + 2.8, CZ - 3, 0x8a4a2a));
      frame.push(box(0.45, 4.2, 0.45, CX + ox, gy + 2.8, CZ + 3, 0x8a4a2a));
    }
    // cross beams and gold trim
    frame.push(box(9.6, 0.4, 0.4, CX, gy + 4.8, CZ - 3, 0x96703e));
    frame.push(box(9.6, 0.4, 0.4, CX, gy + 4.8, CZ + 3, 0x96703e));
    frame.push(box(9.6, 0.16, 0.16, CX, gy + 5.1, CZ - 2.8, 0xd4af37));
    frame.push(box(9.6, 0.16, 0.16, CX, gy + 5.1, CZ + 2.8, 0xd4af37));
    frame.push(box(0.4, 0.4, 6.8, CX - 4.4, gy + 4.8, CZ, 0x96703e));
    frame.push(box(0.4, 0.4, 6.8, CX + 4.4, gy + 4.8, CZ, 0x96703e));
    // launch rail: raised timber rail running east from the frame, with a winch drum
    for (let i = 0; i < 7; i++) {
      const rx = CX - 8 + i * 1.8;
      frame.push(box(0.3, 1.1, 0.3, rx, gy + 0.55, CZ + 4.5, 0x6e4630));
      frame.push(box(1.5, 0.28, 0.7, rx, gy + 1.2, CZ + 4.5, 0x8a5f33));
    }
    frame.push(box(13.4, 0.22, 0.22, CX - 2.6, gy + 1.45, CZ + 4.5, 0xd4af37));
    frame.push(cyl(0.55, 0.55, 0.7, CX - 8.6, gy + 1.5, CZ + 4.5, 0x5a3d22));
    frame.push(cyl(0.28, 0.28, 0.85, CX - 8.6, gy + 1.5, CZ + 4.5, 0xb5541f));
    frame.push(cyl(0.16, 0.16, 0.5, CX + 4.6, gy + 4.0, CZ, 0xd4af37));
    this.merged(frame, this.group);

    // thermal lamp: one glowing head on the frame, driven by the thermal
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.42, 12, 10), this.lampMat);
    lamp.position.set(CX, gy + 5.5, CZ);
    lamp.castShadow = false;
    this.group.add(lamp);

    // six paper lanterns waiting on the rail
    for (let i = 0; i < NEED; i++) {
      const x = CX - 7.2 + i * 1.9;
      const g = new THREE.Group();
      const env = new THREE.Mesh(new THREE.SphereGeometry(0.62, 12, 10), this.lanternMat);
      env.scale.set(1, 1.18, 1); env.castShadow = false;
      const core = new THREE.Mesh(new THREE.SphereGeometry(0.34, 10, 8), this.lanternCore);
      core.castShadow = false;
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.34, 0.16, 10), mats.std({ color: 0x8a4a2a, roughness: 0.8 }));
      cap.position.y = 0.78; cap.castShadow = false;
      g.add(env, core, cap);
      g.position.set(x, gy + 2.1, CZ + 4.5);
      this.group.add(g);
      this.lanterns.push({ mesh: env, state: 0, t: 0, x, z: CZ + 4.5 });
      // keep the whole lantern group reachable via the envelope's parent
      (env as any).__grp = g;
    }

    this.ring = inst.add('ring', { x: CX, y: gy + 0.1, z: CZ + 4.5, scale: 2.4, color: 0xffd23f, owner: this.group });
    props.add(this.group, 'neon', { x: CX, y: gy + 6.6, z: CZ - 3.2, text: 'LANTERN', color: 0xffb347 });
    props.add(this.group, 'lamp', { x: CX - 6, y: gy, z: CZ - 5 });
    props.add(this.group, 'floodlight', { x: CX + 6, y: gy, z: CZ - 5, rotY: Math.PI });
    props.add(this.group, 'cones', { x: CX + 8, y: gy, z: CZ + 6, rotY: 0.4 });

    this.keeper = new CharacterModel(MODELS.man);
    this.keeper.applyLook(randomLook('worker', false, () => 0.31));
    this.keeper.object.position.set(CX - 3.2, gy, CZ + 1.5);
    this.keeper.object.rotation.y = Math.PI;
    this.keeper.whenReady.then(() => this.keeper?.play('idle', 0)).catch(() => {});
    this.group.add(this.keeper.object);

    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 13, gy + 0.9, CZ + 9), -Math.PI / 2, 0xb5541f);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private resetLanterns() {
    for (let i = 0; i < this.lanterns.length; i++) {
      const l = this.lanterns[i];
      l.state = 0; l.t = 0;
      const grp = (l.mesh as any).__grp as THREE.Group;
      grp.position.set(l.x, this.gy + 2.1, l.z);
    }
  }

  private start() {
    if (this.live || this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'north forest sky lantern bank')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for the bank`);
      return;
    }
    this.live = true;
    this.elapsed = 0; this.left = RUN_T; this.lifted = 0; this.bad = 0;
    this.rising = true; this.checkAcc = 0; this.lastRising = null;
    this.resetLanterns();
    this.game.bus.emit('mission', { kind: 'start', id: 'north-forest-sky-lantern-bank', text: 'Lift 6 lanterns on the thermal' });
    this.game.hud.toast('THERMAL RISING', 'Tap to lift only while the lamp is gold and rising');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, this.gy + 2, CZ) });
  }

  private lift() {
    if (!this.live) return;
    if (this.rising) {
      const l = this.lanterns[this.lifted];
      if (l) { l.state = 1; l.t = 0; }
      this.lifted++;
      this.game.hud.toast('LANTERN UP', `${this.lifted}/${NEED} lifted on the rise`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.4, position: new THREE.Vector3(CX, this.gy + 3, CZ + 4.5) });
      if (this.lifted >= NEED) this.bank();
      return;
    }
    this.bad++;
    this.left = Math.max(0, this.left - 10);
    try { this.game.wanted.addHeat(15); } catch { /* wanted optional */ }
    this.game.hud.toast('FALLING LIFT', 'The thermal dropped - 10 seconds lost, heat rises');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, this.gy + 3, CZ + 4.5) });
    if (this.left <= 0) this.drop('timeout');
  }

  private bank() {
    if (!this.live) return;
    this.live = false;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'sky lantern bank' });
    if (this.bad === 0) {
      try {
        this.game.wanted.heat = Math.max(0, this.game.wanted.heat - 25);
        if (this.game.wanted.heat <= 0) this.game.wanted.clear?.();
      } catch { /* wanted optional */ }
      this.game.hud.toast('BANK BANKED', `+${PAY.gig} dollars - clean bank, 25 heat cleared`);
    } else {
      this.game.hud.toast('BANK BANKED', `+${PAY.gig} dollars - ${this.bad} falling lift${this.bad === 1 ? '' : 's'}`);
    }
    this.game.bus.emit('mission', { kind: 'pass', id: 'north-forest-sky-lantern-bank' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 3, CZ) });
    this.setHud('');
  }

  stop() { if (this.live) this.drop('stopped'); }

  private drop(_why: string) {
    if (!this.live) return;
    this.live = false;
    this.game.hud.toast('BANK LOST', `${this.lifted}/${NEED} lifted - the thermal took the rest`);
    this.game.bus.emit('mission', { kind: 'fail', id: 'north-forest-sky-lantern-bank' });
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (!this.live) this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.game.frameBlips.push(this.blip);
    if (this.keeper && dx * dx + dz * dz < 120 * 120) this.keeper.update(d);
    if (!this.live) {
      this.lampMat.emissive.setHex(0xffc23e);
      this.lampMat.emissiveIntensity = 1.1 + Math.sin(this.game.time * 2) * 0.25;
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'north-forest-sky-lantern-bank', x: CX, y: this.gy + 1, z: CZ, r: 5, priority: 4,
          label: `Start the lantern bank - ${PAY.petty} dollars, 6 clean lifts pay ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud('');
      return;
    }
    this.elapsed += d;
    this.left -= d;
    if (this.left <= 0) { this.drop('timeout'); return; }
    // thermal check: 10 Hz, only while live
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      const raining = (this.game as any).weather?.raining === true;
      const riseWin = raining ? 5.5 : RISE;
      const nowRising = (this.elapsed % CYCLE) < riseWin;
      if (nowRising !== this.rising) {
        this.rising = nowRising;
        if (this.ring) this.ring.setColor(nowRising ? 0x3cdc5a : 0xff5533);
      }
      if (nowRising !== this.lastRising) {
        this.lastRising = nowRising;
        this.lampMat.emissive.setHex(nowRising ? 0xffc23e : 0xff5533);
        this.lampMat.emissiveIntensity = nowRising ? 1.8 : 0.7;
      }
    }
    // lifted lanterns ride the thermal upward, then drift in the open sky
    for (let i = 0; i < this.lanterns.length; i++) {
      const l = this.lanterns[i];
      const grp = (l.mesh as any).__grp as THREE.Group;
      if (l.state === 1) {
        l.t += d / LIFT_S;
        const k = Math.min(1, l.t);
        grp.position.y = this.gy + 2.1 + k * k * (1 - k * 0.4) * 17;
        if (l.t >= 1) l.state = 2;
      } else if (l.state === 2) {
        grp.position.y = this.gy + 19.1 + Math.sin(this.game.time * 0.8 + i * 1.3) * 0.5;
        grp.position.x = l.x + Math.sin(this.game.time * 0.35 + i) * 1.2;
      }
    }
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
      (this.game as any).interact?.offer({
        id: 'north-forest-sky-lantern-bank-lift', x: CX, y: this.gy + 1, z: CZ + 4.5, r: 5, priority: 7,
        label: this.rising ? `Lift lantern ${Math.min(this.lifted + 1, NEED)}/${NEED} - thermal RISING` : `Lift lantern ${Math.min(this.lifted + 1, NEED)}/${NEED} - thermal FALLING, -10s and heat`,
        act: () => this.lift(),
      });
    }
    this.setHud(`LANTERNS ${this.lifted}/${NEED} - ${this.rising ? 'RISING' : 'FALLING'} - ${Math.ceil(this.left)}s left`);
  }

  busy(): boolean { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, lifted: this.lifted, bad: this.bad, rising: this.rising, left: Math.max(0, Math.ceil(this.left)) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.hud?.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.ring?.remove(); this.ring = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.lampMat.dispose();
    delete (this.game as any).northForestSkyLanternBank;
  }
}
