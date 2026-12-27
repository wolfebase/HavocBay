// clearing: 48
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -249, CZ = -1479;
const NEAR = 300;
const RUN_TIME = 240;
const SEG = 10;
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const _c = new THREE.Color();
const _up = new THREE.Vector3(0, 1, 0);

interface RootDef { heading: number; len: number; hiker: number; color: number }
interface Hiker { model: CharacterModel; x: number; y: number; z: number; root: number; dist: number; ring: ReturnType<typeof inst.add>; rescued: boolean }

const ROOTS: RootDef[] = [
  { heading: -0.6, len: 46, hiker: 38, color: 0x7ee35a },
  { heading: 0.55, len: 52, hiker: 44, color: 0xffd23f },
  { heading: 2.2, len: 58, hiker: 48, color: 0xff8a3d },
  { heading: -2.4, len: 42, hiker: 34, color: 0x3fd0ff },
];

export class RootedAnchorRescue implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private sled = new THREE.Group();
  private sledGeos: THREE.BufferGeometry[] = [];
  private rails!: InstBatch;
  private hubRing: ReturnType<typeof inst.add> | null = null;
  private hikers: Hiker[] = [];
  private running = false;
  private runT = 0;
  private root = 0;
  private s = 0;
  private speed = 0;
  private rescues = 0;
  private switches = 0;
  private offCd = 0;
  private best = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#7ee35a', size: 9 };
  private gy = 35.4;

  constructor(private game: Game) {
    (game as any).rootedAnchorRescue = this;
    this.group.name = 'rooted-anchor-rescue';
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    this.buildDressing();
    this.buildRails();
    this.buildSled();
    this.buildHikers();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#d8ffb0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return this.gy;
  }

  private rootPos(root: number, d: number, out: { x: number; y: number; z: number }) {
    const r = ROOTS[root];
    out.x = CX + Math.sin(r.heading) * d;
    out.z = CZ + Math.cos(r.heading) * d;
    out.y = this.ground(out.x, out.z);
    return out;
  }

  private buildDressing() {
    const sx = CX - 6, sz = CZ + 5;
    props.add(this.group, 'stall', { x: sx, y: this.ground(sx, sz), z: sz, rotY: 0.3, text: 'RESCUE\nSLED', color: 0x4caf50 });
    props.add(this.group, 'gantry', { x: CX, y: this.ground(CX, CZ - 9), z: CZ - 9, rotY: 0.2, text: 'ROOT RESCUE', color: 0x7ee35a });
    props.add(this.group, 'lamp', { x: CX + 7, y: this.ground(CX + 7, CZ + 7), z: CZ + 7 });
    props.add(this.group, 'floodlight', { x: CX - 9, y: this.ground(CX - 9, CZ - 6), z: CZ - 6, rotY: 0.6 });
    props.add(this.group, 'crates', { x: CX + 8.5, y: this.ground(CX + 8.5, CZ - 4), z: CZ - 4, rotY: -0.3 });
    props.add(this.group, 'crates', { x: CX - 8.5, y: this.ground(CX - 8.5, CZ + 3), z: CZ + 3, rotY: 0.4 });
    props.add(this.group, 'barrier', { x: CX + 4, y: this.ground(CX + 4, CZ + 9), z: CZ + 9, rotY: 0.1 });
    props.add(this.group, 'cones', { x: CX - 3.5, y: this.ground(CX - 3.5, CZ + 9), z: CZ + 9, rotY: 0.2 });
    this.hubRing = inst.add('ring', { x: CX, y: this.gy + 0.08, z: CZ, scale: 3, color: 0x7ee35a, owner: this.group });
  }

  private buildRails() {
    this.rails = inst.batch('box', ROOTS.length * SEG, { owner: this.group });
    const tmp = { x: 0, y: 0, z: 0 };
    for (let r = 0; r < ROOTS.length; r++) {
      const def = ROOTS[r];
      for (let i = 0; i < SEG; i++) {
        const d = (i + 0.5) * def.len / SEG;
        this.rootPos(r, d, tmp);
        _p.set(tmp.x, tmp.y + 0.12, tmp.z);
        _q.setFromAxisAngle(_up, def.heading);
        _s.set(0.55, 0.24, def.len / SEG + 0.12);
        _m.compose(_p, _q, _s);
        this.rails.setMatrixAt(r * SEG + i, _m);
        _c.setHex(def.color); this.rails.setColorAt(r * SEG + i, _c);
      }
    }
    this.highlightRoot();
  }

  private highlightRoot() {
    if (!this.rails) return;
    for (let r = 0; r < ROOTS.length; r++) {
      _c.setHex(r === this.root ? ROOTS[r].color : 0x4a5a3a);
      for (let i = 0; i < SEG; i++) this.rails.setColorAt(r * SEG + i, _c);
    }
  }

  private buildSled() {
    const parts: THREE.BufferGeometry[] = [];
    const deck = new THREE.BoxGeometry(2.4, 0.12, 0.8).toNonIndexed(); deck.translate(0, 0.3, 0); parts.push(deck);
    const nose = new THREE.ConeGeometry(0.4, 1.0, 4).toNonIndexed(); nose.rotateZ(Math.PI / 2); nose.rotateY(Math.PI / 4); nose.translate(1.6, 0.3, 0); parts.push(nose);
    for (const dz of [-0.35, 0.35]) {
      const runner = new THREE.BoxGeometry(2.9, 0.07, 0.12).toNonIndexed(); runner.translate(0, 0.07, dz); parts.push(runner);
      const riser = new THREE.BoxGeometry(0.09, 0.26, 0.12).toNonIndexed(); riser.translate(-1.25, 0.18, dz); parts.push(riser);
    }
    const bar = new THREE.BoxGeometry(0.09, 0.09, 1.2).toNonIndexed(); bar.translate(-0.8, 0.78, 0); parts.push(bar);
    for (const dz of [-0.5, 0.5]) {
      const post = new THREE.BoxGeometry(0.09, 0.5, 0.09).toNonIndexed(); post.translate(-0.8, 0.52, dz); parts.push(post);
    }
    const anchor = new THREE.CylinderGeometry(0.16, 0.16, 0.5, 8).toNonIndexed(); anchor.translate(-0.8, 0.2, 0); parts.push(anchor);
    const rope = new THREE.BoxGeometry(0.05, 0.05, 0.9).toNonIndexed(); rope.translate(0.4, 0.55, 0); parts.push(rope);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.sledGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0xe88a2a, roughness: 0.5, metalness: 0.25 }));
      mesh.castShadow = false;
      this.sled.add(mesh);
      const glowGeo = new THREE.BoxGeometry(0.8, 0.1, 0.6); this.sledGeos.push(glowGeo);
      const glow = new THREE.Mesh(glowGeo, mats.basic({ color: 0xffe9a8 })); glow.position.set(-0.1, 0.4, 0); this.sled.add(glow);
    }
    this.sled.name = 'rooted-sled';
    this.placeSled();
    this.group.add(this.sled);
  }

  private buildHikers() {
    const tmp = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < ROOTS.length; i++) {
      this.rootPos(i, ROOTS[i].hiker, tmp);
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      try { m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.13)); } catch { /* default look */ }
      m.object.position.set(tmp.x, tmp.y, tmp.z);
      m.object.rotation.y = Math.atan2(CX - tmp.x, CZ - tmp.z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      const ring = inst.add('ring', { x: tmp.x, y: tmp.y + 0.08, z: tmp.z, scale: 2, color: ROOTS[i].color, owner: this.group });
      this.hikers.push({ model: m, x: tmp.x, y: tmp.y, z: tmp.z, root: i, dist: ROOTS[i].hiker, ring, rescued: false });
    }
  }

  private placeSled() {
    const tmp = { x: 0, y: 0, z: 0 };
    this.rootPos(this.root, this.s, tmp);
    this.sled.position.set(tmp.x, tmp.y + 0.05, tmp.z);
    this.sled.rotation.set(0, ROOTS[this.root].heading, 0);
    const p = this.game.player;
    if (p) { p.position.set(tmp.x, tmp.y + 1, tmp.z); p.facing = ROOTS[this.root].heading; }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 9 && h < 18;
  }

  busy(): boolean { return this.running; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.running || !this.open() || this.disposed) return;
    const p = this.game.player;
    if (!p || p.vehicle || (this.game as any).dead) return;
    if (!charge(this.game, PAY.petty, 'rooted anchor rescue entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to join the rescue`);
      return;
    }
    this.running = true;
    this.runT = RUN_TIME; this.root = 0; this.s = 0; this.speed = 0;
    this.rescues = 0; this.switches = 0; this.offCd = 0;
    for (const h of this.hikers) { h.rescued = false; h.ring.setVisible(true); }
    this.highlightRoot();
    this.placeSled();
    try { this.game.bus.emit('mission', { kind: 'start', id: 'rooted-anchor-rescue', text: 'Ride the root rails to all 4 stranded hikers' }); } catch { /* optional */ }
    this.game.hud.toast('ROOT RESCUE', `4 hikers in 4 minutes - W rides, A/D changes root, no switch pays big`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.speed = 0;
    this.setHud('');
    try { this.game.bus.emit('mission', { kind: 'fail', id: 'rooted-anchor-rescue' }); } catch { /* optional */ }
  }

  private finish() {
    this.running = false;
    this.speed = 0;
    this.setHud('');
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'rooted anchor rescue' });
    if (this.switches === 0) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'no root switch bonus' });
      this.game.hud.toast('ALL RESCUED - NO SWITCH', `+${PAY.job + PAY.score} dollars - one root, perfect ride`);
    } else {
      this.game.hud.toast('ALL RESCUED', `+${PAY.job} dollars - ${this.switches} root switches`);
    }
    if (this.rescues > this.best) { this.best = this.rescues; try { localStorage.setItem('havocbay-rooted-anchor-rescue', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
    try { this.game.bus.emit('mission', { kind: 'pass', id: 'rooted-anchor-rescue' }); } catch { /* optional */ }
  }

  private switchRoot(dir: number) {
    const next = (this.root + dir + ROOTS.length) % ROOTS.length;
    if (next === this.root) return;
    this.root = next;
    this.switches++;
    if (this.s > ROOTS[this.root].len - 1) this.s = ROOTS[this.root].len - 1;
    this.speed *= 0.4;
    this.highlightRoot();
    this.placeSled();
    this.game.hud.toast('ROOT CHANGED', `Root ${this.root + 1} of 4 - no-switch bonus lost`);
  }

  private rescueCheck() {
    for (const h of this.hikers) {
      if (h.rescued || h.root !== this.root) continue;
      if (Math.abs(this.s - h.dist) > 2.2) continue;
      h.rescued = true; h.ring.setVisible(false);
      this.rescues++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'hiker rescued on root rail' });
      this.game.hud.toast('HIKER RESCUED', `+${PAY.petty} dollars - ${this.rescues} of 4`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(h.x, 1, h.z) }); } catch { /* optional */ }
      if (this.rescues >= 4) { this.finish(); return; }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (dx * dx + dz * dz < 120 * 120) {
      for (const h of this.hikers) { try { h.model.update(dt); } catch { /* model not ready */ } }
    }
    const open = this.open();
    if (open) this.game.frameBlips.push(this.blip);
    const p = this.game.player;
    if (!this.running) {
      if (open && p && !p.vehicle && !(this.game as any).dead && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'rooted-anchor-rescue-start', x: CX - 6, y: 1, z: CZ + 5, r: 6, priority: 3,
          label: `Rescue 4 hikers on the roots - entry ${PAY.petty} dollars`,
          act: () => this.start(),
        });
        this.setHud('ROOT RESCUE 09:00-18:00 - ride the roots, rescue 4 hikers');
      } else this.setHud('');
      return;
    }
    if (!p || p.vehicle || (this.game as any).dead) { this.stop(); return; }
    const d = Math.min(dt, 0.05);
    this.runT -= d;
    if (this.runT <= 0) {
      this.game.hud.toast('TIME UP', `${this.rescues} of 4 hikers rescued`);
      this.stop(); return;
    }
    const input = (this.game as any).input;
    const fwd = typeof input?.axis === 'function' ? input.axis('KeyS', 'KeyW') : 0;
    if (typeof input?.pressed === 'function') {
      if (input.pressed('KeyA')) this.switchRoot(-1);
      if (input.pressed('KeyD')) this.switchRoot(1);
    }
    if (fwd !== 0) this.speed += fwd * 16 * d;
    else this.speed -= Math.sign(this.speed) * Math.min(Math.abs(this.speed), 10 * d);
    this.speed = Math.max(-5, Math.min(13, this.speed));
    this.s += this.speed * d;
    this.offCd -= d;
    if (this.s < 0) { this.s = 0; this.speed = 0; }
    const len = ROOTS[this.root].len;
    if (this.s > len) {
      if (this.offCd <= 0) {
        this.offCd = 3;
        const lost = takeUpTo(this.game, PAY.petty, 'rode off the root line');
        this.game.hud.toast('OFF THE ROOT', lost > 0 ? `-${lost} dollars - roots only pull forward` : 'Off the root - roots only pull forward');
      }
      this.s = len - 1.5; this.speed = -3;
    }
    this.placeSled();
    this.rescueCheck();
    if (this.running) this.setHud(`ROOTS ${this.rescues}/4 - ${Math.ceil(this.runT)}s - Root ${this.root + 1} - W ride, A/D switch`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, rescues: this.rescues, switches: this.switches, root: this.root, s: Math.round(this.s * 10) / 10, speed: Math.round(this.speed * 10) / 10, open: this.open(), runT: Math.max(0, Math.ceil(this.runT)) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.rails?.dispose();
    this.hubRing?.remove(); this.hubRing = null;
    for (const h of this.hikers) h.ring.remove();
    this.hikers.length = 0;
    for (const g of this.sledGeos) g.dispose();
    this.sledGeos.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).rootedAnchorRescue;
  }
}
