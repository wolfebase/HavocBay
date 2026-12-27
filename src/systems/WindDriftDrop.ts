import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHint } from '../ui/KeyHint';

const CX = 1100, CZ = -1660;
const DECK_H = 6;            // platform deck height above local ground
const DROP_H = 12;           // crate release height above local ground
const RUN_S = 240;
const HIT_R = 1.5;           // metres from a ring centre to bank it
const RINGS: { dx: number; dz: number }[] = [
  { dx: -11, dz: 14 }, { dx: -5.5, dz: 18.5 }, { dx: 0, dz: 14.5 }, { dx: 5.5, dz: 18.5 }, { dx: 11, dz: 14 },
];
const _c = new THREE.Color();
const _m = new THREE.Matrix4();

function tinted(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class WindDriftDrop implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = 71.8;
  private rings!: InstBatch;
  private ringPos: { x: number; y: number; z: number; hit: boolean }[] = [];
  private aim: InstHandle;
  private crate = new THREE.Group();
  private crateGeo!: THREE.BufferGeometry;
  private windArrow = new THREE.Group();
  private sock = new THREE.Mesh(new THREE.ConeGeometry(0.35, 1.4, 10), mats.basic({ color: 0xff7a1a }));
  private flags: THREE.Mesh[] = [];
  private flagMats: THREE.Material[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private lookouts: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };

  private active = false;
  private left = 0;
  private hits = 0;
  private aimX = 0;
  private charge = 0;
  private charging = false;
  private wasE = false;
  private falling = false;
  private fallT = 0;
  private vx = 0; private vy = 0; private vz = 0;
  private windX = 1.6; private windZ = 0.9;
  private windT = 0; private windAge = 0;
  private lastArrowX = 99; private lastArrowZ = 99;
  private predT = 0;
  private lastOpen: boolean | null = null;

  constructor(private game: Game) {
    (game as any).windDriftDrop = this;
    this.group.name = 'wind-drift-drop';
    this.game.gfx.scene.add(this.group);
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* 71.8 fallback */ }
    this.build();
    this.rings = inst.batch('ring', RINGS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2) });
    for (let i = 0; i < RINGS.length; i++) {
      const x = CX + RINGS[i].dx, z = CZ + RINGS[i].dz;
      const y = this.groundAt(x, z);
      this.ringPos.push({ x, y, z, hit: false });
      _m.makeTranslation(x, y + 0.08, z);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(0xffc23f));
    }
    this.aim = inst.add('ringThin', { x: CX, y: this.gy + 0.1, z: CZ + 15, scale: 1.6, color: 0x35e0ff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private groundAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return this.gy;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 18; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (geo: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => parts.push(tinted(geo, hex));
    for (const sx of [-2.7, 2.7]) for (const sz of [-2.7, 2.7]) push(new THREE.BoxGeometry(0.45, DECK_H, 0.45), CX + sx, this.gy + DECK_H / 2, CZ + sz, 0x5a4632);
    push(new THREE.BoxGeometry(6.2, 0.4, 6.2), CX, this.gy + DECK_H - 0.2, CZ, 0x9a6b3a);
    push(new THREE.BoxGeometry(6.4, 0.25, 6.4), CX, this.gy + DECK_H + 0.1, CZ, 0xb8894a);
    for (const sx of [-3, 3]) push(new THREE.BoxGeometry(0.12, 1.1, 0.12), CX + sx, this.gy + DECK_H + 0.65, CZ - 3, 0x7a7a82);
    for (const sz of [-3, 3]) push(new THREE.BoxGeometry(0.12, 1.1, 0.12), CX - 3, this.gy + DECK_H + 0.65, CZ + sz, 0x7a7a82);
    push(new THREE.BoxGeometry(0.12, 0.12, 6.1), CX + 3, this.gy + DECK_H + 1.2, CZ, 0x7a7a82);
    push(new THREE.BoxGeometry(0.12, 0.12, 6.1), CX - 3, this.gy + DECK_H + 1.2, CZ, 0x7a7a82);
    push(new THREE.BoxGeometry(6.1, 0.12, 0.12), CX, this.gy + DECK_H + 1.2, CZ - 3, 0x7a7a82);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.myGeos.push(merged);
      const deck = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
      deck.castShadow = false; deck.receiveShadow = true;
      deck.matrixAutoUpdate = false; deck.updateMatrix();
      this.group.add(deck);
    }
    props.add(this.group, 'lamp', { x: CX - 7, z: CZ - 4, color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: CX + 7.5, z: CZ - 4, rotY: Math.PI, color: 0xffe9a0 });
    props.add(this.group, 'crates', { x: CX - 5.5, z: CZ - 3.5, rotY: 0.4, color: 0x9a6b3a });
    // windsock pole + sock
    const sockPole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 4.2, 8), mats.std({ color: 0x8a8f96, roughness: 0.5, metalness: 0.6 }));
    sockPole.position.set(CX + 4.5, this.gy + 2.1, CZ - 3.5);
    this.group.add(sockPole);
    this.sock.geometry.rotateX(Math.PI / 2);
    this.sock.position.set(CX + 4.5, this.gy + 4.1, CZ - 3.5);
    this.sock.castShadow = false;
    this.group.add(this.sock);
    // wind arrow on the deck: pole + scaled arrow pointing where the wind blows
    const arrowPole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 1.1, 8), mats.std({ color: 0x55555e, roughness: 0.5, metalness: 0.6 }));
    arrowPole.position.set(CX, this.gy + DECK_H + 0.55, CZ - 2.4);
    this.group.add(arrowPole);
    const shaftGeo = new THREE.BoxGeometry(0.14, 0.14, 1);
    shaftGeo.translate(0, 0, 0.5);
    const headGeo = new THREE.ConeGeometry(0.3, 0.7, 10);
    headGeo.rotateX(Math.PI / 2); headGeo.translate(0, 0, 1.35);
    this.myGeos.push(shaftGeo, headGeo);
    this.windArrow.add(new THREE.Mesh(shaftGeo, mats.basic({ color: 0x35e0ff })));
    this.windArrow.add(new THREE.Mesh(headGeo, mats.basic({ color: 0xffd23f })));
    this.windArrow.position.set(CX, this.gy + DECK_H + 1.2, CZ - 2.4);
    this.group.add(this.windArrow);
    // two flag poles
    for (let i = 0; i < 2; i++) {
      const fx = CX - 3.2 + i * 6.4, fz = CZ - 4.2;
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 3.6, 8), mats.std({ color: 0x77777f, roughness: 0.5, metalness: 0.6 }));
      pole.position.set(fx, this.gy + 1.8, fz);
      this.group.add(pole);
      const fm = mats.uniqueBasic({ color: i ? 0xff5a3c : 0x35e0ff, side: THREE.DoubleSide });
      this.flagMats.push(fm);
      const flag = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 0.75), fm);
      flag.position.set(fx, this.gy + 3.25, fz);
      this.flags.push(flag);
      this.group.add(flag);
    }
    // reusable crate (one mesh pair, moved through the air)
    this.crateGeo = new THREE.BoxGeometry(0.9, 0.9, 0.9);
    this.myGeos.push(this.crateGeo);
    const box = new THREE.Mesh(this.crateGeo, mats.std({ color: 0x9a6b3a, roughness: 0.85 }));
    const tape = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.18, 0.92), mats.std({ color: 0x3a2a18, roughness: 0.9 }));
    tape.position.y = 0.15;
    this.crate.add(box, tape);
    this.crate.visible = false;
    this.group.add(this.crate);
    // four lookouts
    const spots: [number, number, number][] = [[-4.2, -1.5, 0.6], [4.2, -1.5, -0.6], [-4.5, 4.5, Math.PI], [4.5, 4.5, Math.PI]];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(CX + spots[i][0], this.groundAt(CX + spots[i][0], CZ + spots[i][1]), CZ + spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.lookouts.push(m);
      this.group.add(m.object);
    }
  }

  private sampleWind() {
    const w: any = (this.game as any).weather;
    if (w?.wind && typeof w.wind.x === 'number' && typeof w.wind.z === 'number') {
      this.windX = Math.max(-6, Math.min(6, w.wind.x));
      this.windZ = Math.max(-6, Math.min(6, w.wind.z));
    } else if (this.windAge >= 20) {
      this.windAge = 0;
      const a = Math.random() * Math.PI * 2, s = 1.6 + Math.random() * 2.8;
      this.windX = Math.sin(a) * s; this.windZ = Math.cos(a) * s;
    }
  }

  private predict(): { x: number; y: number; z: number } {
    const rx = CX + this.aimX, ry = this.gy + DROP_H, rz = CZ + 2;
    const vz0 = this.charge * 7;
    let x = rx, y = ry, z = rz, vy = 0, t = 0;
    const step = 0.12;
    while (t < 4 && y > this.gy - 2) {
      const ramp = Math.min(1, t * 0.9);
      x += this.windX * ramp * step;
      z += (vz0 + this.windZ * ramp) * step;
      vy -= 9.8 * step; y += vy * step; t += step;
      if (y < this.groundAt(x, z) + 0.45) break;
    }
    return { x, y: Math.max(this.groundAt(x, z) + 0.08, this.gy + 0.08), z };
  }

  private start() {
    if (this.active || this.disposed || this.game.dead || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'wind drift drop entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`);
      return;
    }
    this.active = true; this.left = RUN_S; this.hits = 0; this.aimX = 0; this.charge = 0; this.falling = false;
    for (const r of this.ringPos) r.hit = false;
    for (let i = 0; i < RINGS.length; i++) this.rings.setColorAt(i, _c.setHex(0xffc23f));
    this.game.bus.emit('mission', { kind: 'start', id: 'wind-drift-drop', text: 'Hit 5 rings before the wind argues back' });
    this.game.hud.toast('WIND DRIFT DROP', `Read the arrow, ${keyHint('E', true)} to charge, release to drop`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/back_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, this.gy + 6, CZ) });
  }

  stop() {
    if (!this.active) { this.setHud(''); return; }
    this.active = false; this.falling = false; this.charging = false;
    this.crate.visible = false; this.aim.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'wind-drift-drop', text: 'Run over' });
  }

  private drop() {
    if (!this.active || this.falling) return;
    this.falling = true; this.fallT = 0; this.charging = false;
    this.vx = 0; this.vy = 0; this.vz = this.charge * 7;
    this.crate.position.set(CX + this.aimX, this.gy + DROP_H, CZ + 2);
    this.crate.rotation.set(0, this.aimX * 0.05, 0);
    this.crate.visible = true;
    this.aim.setVisible(false);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/back_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 6, CZ) });
  }

  private land() {
    this.falling = false; this.crate.visible = false;
    let best = -1, bd = 1e9;
    for (let i = 0; i < this.ringPos.length; i++) {
      const d = Math.hypot(this.crate.position.x - this.ringPos[i].x, this.crate.position.z - this.ringPos[i].z);
      if (d < bd) { bd = d; best = i; }
    }
    if (best >= 0 && bd <= HIT_R && !this.ringPos[best].hit) {
      this.ringPos[best].hit = true; this.hits++;
      this.rings.setColorAt(best, _c.setHex(0x3cdc5a));
      this.game.hud.toast('RING BANKED', `${this.hits} of 5`);
      if (this.hits === 4) { this.game.bus.emit('cash', { amount: PAY.job, reason: 'wind drift drop - 4 rings' }); this.game.hud.toast('FOUR RINGS', `+${PAY.job} dollars`); }
      if (this.hits === 5) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'wind drift drop - perfect' });
        this.game.hud.toast('PERFECT DROP', `All 5 rings - +${PAY.score} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'wind-drift-drop', text: 'All five rings' });
        this.stop();
      }
    } else if (best >= 0 && bd <= HIT_R) {
      this.game.hud.toast('ALREADY BANKED', 'Aim for a fresh ring');
    } else {
      if (!charge(this.game, PAY.petty, 'wind drift drop miss')) this.game.hud.toast('MISS', 'Out of rings - no cash for the fee');
      else this.game.hud.toast('MISS', `Out of rings - ${PAY.petty} dollars lost`);
    }
    this.charge = 0;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < 300 * 300;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.open() !== this.lastOpen) { this.lastOpen = this.open(); if (!this.lastOpen && this.active) this.stop(); }
    const p = this.game.player.position;
    const nearPlat = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64;
    if (!this.active && this.open() && nearPlat) {
      (this.game as any).interact?.offer({
        id: 'wind-drift-drop-start', x: CX, y: this.gy + 6, z: CZ, r: 8, priority: 3,
        label: `Wind Drift Drop - ${PAY.petty} dollars entry`,
        act: () => this.start(),
      });
    }
    this.windT += d; this.windAge += d;
    if (this.windT >= 0.2) { this.windT = 0; this.sampleWind(); }
    const spd = Math.hypot(this.windX, this.windZ);
    if (Math.abs(this.windX - this.lastArrowX) > 0.1 || Math.abs(this.windZ - this.lastArrowZ) > 0.1) {
      this.lastArrowX = this.windX; this.lastArrowZ = this.windZ;
      const yaw = Math.atan2(this.windX, this.windZ);
      this.windArrow.rotation.y = yaw;
      this.windArrow.scale.set(1, 1, Math.max(0.5, 1 + spd * 0.45));
      this.sock.rotation.y = yaw;
      this.sock.position.set(CX + 4.5 + Math.sin(yaw) * 0.7, this.gy + 4.1, CZ - 3.5 + Math.cos(yaw) * 0.7);
      for (let i = 0; i < this.flags.length; i++) this.flags[i].position.set(this.flags[i].position.x, this.gy + 3.25, this.flags[i].position.z);
    }
    if (dx * dx + dz * dz < 14400) {
      for (let i = 0; i < this.lookouts.length; i++) this.lookouts[i].update(d);
      for (let i = 0; i < this.flags.length; i++) {
        this.flags[i].rotation.y = Math.atan2(this.windX, this.windZ) + Math.sin(this.game.time * 2 + i * 1.7) * 0.15;
        this.flags[i].rotation.z = Math.sin(this.game.time * 3 + i * 2.1) * 0.06;
      }
    }
    if (!this.active) {
      if (this.aim.visible) this.aim.setVisible(false);
      this.setHud('');
      if (nearPlat && this.open()) this.game.frameBlips.push(this.blip);
      return;
    }
    this.left -= d;
    if (this.left <= 0) {
      this.game.hud.toast('TIME UP', `${this.hits} of 5 rings banked`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'wind-drift-drop', text: 'Time up' });
      this.stop();
      return;
    }
    if (nearPlat) this.game.frameBlips.push(this.blip);
    const eDown = this.game.input.down('KeyE');
    if (!this.falling && !nearPlat) { this.aim.setVisible(false); this.charging = false; }
    if (!this.falling && nearPlat) {
      this.aimX = Math.max(-13, Math.min(13, this.aimX + this.game.input.axis('KeyA', 'KeyD') * 10 * d));
      if (eDown && !this.wasE) this.charging = true;
      if (this.charging && eDown) this.charge = Math.min(1, this.charge + d / 1.2);
      if (this.charging && !eDown) { this.drop(); }
      if (eDown && !this.falling) {
        (this.game as any).interact?.offer({
          id: 'wind-drift-drop-charge', x: CX, y: this.gy + 6, z: CZ, r: 8, priority: 4, hold: 1.2,
          label: `Hold to charge - release to drop (${Math.round(this.charge * 100)}%)`,
          act: () => this.drop(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'wind-drift-drop-charge', x: CX, y: this.gy + 6, z: CZ, r: 8, priority: 4, hold: 1.2,
          label: 'Hold E to charge a drop - release to fly',
          act: () => this.drop(),
        });
      }
      this.predT -= d;
      if (this.predT <= 0) {
        this.predT = 0.1;
        const pr = this.predict();
        this.aim.set(pr.x, pr.y, pr.z, 1.6 + this.charge * 0.5);
        this.aim.setVisible(true);
      }
      this.crate.visible = false;
    }
    this.wasE = eDown;
    if (this.falling) {
      this.fallT += d;
      const ramp = Math.min(1, this.fallT * 0.9);
      this.crate.position.x += this.windX * ramp * d;
      this.crate.position.z += (this.vz + this.windZ * ramp) * d;
      this.vy -= 9.8 * d;
      this.crate.position.y += this.vy * d;
      this.crate.rotation.x += d * 1.4;
      if (this.crate.position.y <= this.groundAt(this.crate.position.x, this.crate.position.z) + 0.45) {
        this.crate.position.y = this.groundAt(this.crate.position.x, this.crate.position.z) + 0.45;
        this.land();
      }
    }
    this.setHud(`WIND DROP ${this.hits}/5 - ${Math.ceil(this.left)}s - wind ${spd.toFixed(1)} - lead the arrow`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, hits: this.hits, timeLeft: Math.max(0, Math.ceil(this.left)), wind: Math.round(Math.hypot(this.windX, this.windZ) * 10) / 10, open: this.open(), falling: this.falling };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    for (const m of this.lookouts) m.object.parent?.remove(m.object);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.flagMats) m.dispose();
    this.sock.geometry.dispose();
    this.rings?.dispose();
    this.aim?.remove();
    this.hud?.remove();
    delete (this.game as any).windDriftDrop;
  }
}
