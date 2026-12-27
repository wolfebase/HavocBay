import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';

const CX = 260, CZ = 464;
const NEAR = 320;
const MAX_CANS = 12;
const SPREAD_R = 9;
const SPREAD_R2 = SPREAD_R * SPREAD_R;
const MIN_GAP = 2.5;
const FIRST_FUSE = 1.2;
const CHAIN_FUSE = 0.35;
const PER_CAN = 30;

interface Can { x: number; z: number; fuse: number }

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class GasCanChainReaction implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private cans!: InstBatch;
  private startRing: InstHandle;
  private placeRing: InstHandle;
  private flames: THREE.Mesh[] = [];
  private flameGeo: THREE.ConeGeometry | null = null;
  private flameMat: THREE.Material;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff7a1a', size: 11 };
  private disposed = false;
  private state: 'idle' | 'placing' | 'burning' | 'done' = 'idle';
  private placed: Can[] = [];
  private chain = 0;
  private carCount = 0;
  private doneT = 0;
  private triggeredCars = new Set<unknown>();

  constructor(private game: Game) {
    (game as any).gasCanChainReaction = this;
    this.group.name = 'gas-can-chain-reaction';
    this.game.gfx.scene.add(this.group);
    if (!inst.hasKind('cylinder')) {
      const geo = new THREE.CylinderGeometry(0.32, 0.32, 0.82, 10);
      geo.translate(0, 0.41, 0);
      inst.defineKind('cylinder', geo, mats.std({ color: 0xd63b22, roughness: 0.55, metalness: 0.35 }));
    }
    this.flameMat = mats.uniqueBasic({ color: 0xff8c1a, transparent: true, opacity: 0.95 });
    this.buildStreet();
    this.cans = inst.batch('cylinder', MAX_CANS, { owner: this.group });
    this.cans.count = 0;
    this.cans.visible = true;
    this.flameGeo = new THREE.ConeGeometry(0.55, 1.6, 8);
    this.flameGeo.translate(0, 0.8, 0);
    for (let i = 0; i < MAX_CANS; i++) {
      const f = new THREE.Mesh(this.flameGeo, this.flameMat);
      f.visible = false;
      f.castShadow = false;
      this.group.add(f);
      this.flames.push(f);
    }
    this.placeRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xff7a1a, owner: this.group, visible: false });
    this.startRing = inst.add('ringThin', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffb35c;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'placing') this.reset(); });
  }

  busy() { return this.state === 'placing' || this.state === 'burning' || this.state === 'done'; }

  private reset() {
    this.state = 'idle';
    this.placed.length = 0;
    this.chain = 0;
    this.carCount = 0;
    this.doneT = 0;
    this.triggeredCars.clear();
    this.cans.count = 0;
    for (const f of this.flames) f.visible = false;
    this.placeRing.setVisible(false);
    this.setHud('');
  }

  private syncCans() {
    this.cans.count = this.placed.length;
    for (let i = 0; i < this.placed.length; i++) {
      _m.makeTranslation(this.placed[i].x, this.placed[i].fuse === -2 ? -10 : 0, this.placed[i].z);
      this.cans.setMatrixAt(i, _m);
      this.cans.setColorAt(i, _c.setHex(this.placed[i].fuse > 0 ? 0xffa02a : 0xd63b22));
    }
  }

  private startPlacing() {
    if (this.state !== 'idle') return;
    this.reset();
    this.state = 'placing';
    this.game.bus.emit('mission', { kind: 'start', id: 'gas-can-chain', text: 'Place cans, light one' });
    this.game.hud.toast('PLACE YOUR CANS', `Drop up to ${MAX_CANS} cans anywhere - keep them within 9 m of each other`);
  }

  private placeCan() {
    if (this.state !== 'placing' || this.placed.length >= MAX_CANS) return;
    const p = this.game.player.position;
    const x = p.x + Math.sin(this.game.player.facing) * 1.2;
    const z = p.z + Math.cos(this.game.player.facing) * 1.2;
    for (const c of this.placed) if ((c.x - x) ** 2 + (c.z - z) ** 2 < MIN_GAP * MIN_GAP) {
      this.game.hud.toast('TOO CLOSE', 'Move a step further from the last can'); return;
    }
    this.placed.push({ x, z, fuse: -1 });
    this.syncCans();
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/slide_001.ogg', { volume: 0.35, position: new THREE.Vector3(x, 1, z) });
  }

  private clearCans() {
    if (this.state !== 'placing') return;
    this.placed.length = 0;
    this.syncCans();
    this.game.hud.toast('CANS PICKED UP', 'Fresh layout - place again');
  }

  private lightCan(idx: number) {
    if (this.state !== 'placing' || !this.placed[idx] || this.placed[idx].fuse !== -1) return;
    this.state = 'burning';
    this.chain = 0;
    this.carCount = 0;
    this.triggeredCars.clear();
    this.placed[idx].fuse = FIRST_FUSE;
    this.syncCans();
    this.placeRing.setVisible(false);
    this.game.hud.toast('LIT!', 'Run! Watch the street go');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/slide_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.placed[idx].x, 1, this.placed[idx].z) });
  }

  private detonate(i: number) {
    const c = this.placed[i];
    c.fuse = -2;
    this.chain++;
    _m.makeTranslation(c.x, -10, c.z);
    this.cans.setMatrixAt(i, _m);
    const f = this.flames[i];
    if (f) { f.position.set(c.x, 0.4, c.z); f.visible = true; }
    this.game.bus.emit('explosion', { position: new THREE.Vector3(c.x, 0.6, c.z), radius: 6 });
    (this.game as any).pedestrians?.scare?.(new THREE.Vector3(c.x, 0, c.z), 25);
    for (let j = 0; j < this.placed.length; j++) {
      const o = this.placed[j];
      if (o.fuse === -1 && (o.x - c.x) ** 2 + (o.z - c.z) ** 2 < SPREAD_R2) o.fuse = CHAIN_FUSE;
    }
    this.joltCars(c.x, c.z);
    this.syncCans();
    _m.makeTranslation(c.x, -10, c.z);
    this.cans.setMatrixAt(i, _m);
  }

  private joltCars(x: number, z: number) {
    const vehicles: unknown[] = (this.game as any).vehicles ?? [];
    for (const raw of vehicles) {
      const v = raw as { destroyed?: boolean; driver?: unknown; position?: THREE.Vector3 };
      if (!v || v.destroyed || v.driver !== null || !v.position || this.triggeredCars.has(v)) continue;
      if ((v.position.x - x) ** 2 + (v.position.z - z) ** 2 >= SPREAD_R2) continue;
      this.triggeredCars.add(v);
      this.carCount++;
      this.game.bus.emit('explosion', { position: new THREE.Vector3(v.position.x, 0.6, v.position.z), radius: 7 });
    }
  }

  private stepChain(d: number) {
    let burning = false;
    for (let i = 0; i < this.placed.length; i++) {
      const c = this.placed[i];
      if (c.fuse <= 0) continue;
      burning = true;
      c.fuse -= d;
      if (c.fuse > 0) {
        const f = this.flames[i];
        if (f && !f.visible) { f.position.set(c.x, 0.4, c.z); f.visible = true; }
        const s = 1 + Math.sin(this.game.time * 12 + i * 1.9) * 0.25;
        if (f) f.scale.set(s, s * 1.15, s);
      } else this.detonate(i);
    }
    if (!burning && this.chain > 0) {
      const pay = this.chain * this.chain * PER_CAN + this.carCount * 150;
      this.game.bus.emit('cash', { amount: pay, reason: 'gas can chain' });
      (this.game as any).wanted?.addHeat?.(this.chain * 12 + this.carCount * 20);
      this.game.bus.emit('mission', { kind: this.chain >= 2 ? 'pass' : 'fail', id: 'gas-can-chain' });
      this.game.hud.toast(`CHAIN x${this.chain}`, `+${pay} dollars${this.carCount ? ` - ${this.carCount} parked car${this.carCount > 1 ? 's' : ''} joined` : ''}`);
      this.state = 'done';
      this.doneT = 2.5;
    }
  }

  private buildStreet() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number) => {
      const ng = g.index ? g.toNonIndexed() : g;
      ng.translate(x, y, z);
      parts.push(ng);
    };
    for (let i = 0; i < 4; i++) add(new THREE.BoxGeometry(2.4, 0.9, 1), 258 + i * 4, 0.45, 460.5);
    for (let i = 0; i < 4; i++) add(new THREE.BoxGeometry(1, 1, 1), 266 - i * 3, 0.5, 481); // 11 m north of the z=492 road
    add(new THREE.BoxGeometry(3, 2.6, 3), 273, 1.3, 465);
    add(new THREE.BoxGeometry(3, 2.2, 3), 260, 1.1, 481); // 11 m north of the z=492 road, clear of street x=246
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x6b6f75, roughness: 0.85 }));
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (this.state === 'idle') {
      this.startRing.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
      this.startRing.setVisible(onFoot);
      this.placeRing.setVisible(false);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ff7a1a';
      this.game.frameBlips.push(this.blip);
      if (onFoot && interact?.offer) interact.offer({
        id: 'gas-can-chain-start', x: CX, y: 1, z: CZ, r: 5, priority: 5,
        label: `Place up to ${MAX_CANS} cans, then light one`,
        act: () => this.startPlacing(),
      });
      this.setHud('');
      return;
    }
    this.startRing.setVisible(false);

    if (this.state === 'done') {
      this.doneT -= d;
      for (const f of this.flames) if (f.visible) { const s2 = 1.5 + Math.sin(this.game.time * 14) * 0.3; f.scale.set(s2, s2 * 1.2, s2); }
      this.setHud(`CHAIN x${this.chain} - street went off`);
      if (this.doneT <= 0) this.reset();
      return;
    }

    if (this.state === 'burning') {
      this.placeRing.setVisible(false);
      this.stepChain(d);
      if (this.state === 'burning') {
        const n = this.placed.length;
        this.setHud(`CHAIN x${this.chain} / ${n} cans - RUN!`);
        this.game.frameBlips.push(this.blip);
      }
      return;
    }

    // placing
    this.placeRing.set(p.x + Math.sin(this.game.player.facing) * 1.2, 0.06, p.z + Math.cos(this.game.player.facing) * 1.2, 1.6 + Math.sin(this.game.time * 5) * 0.25);
    this.placeRing.setVisible(onFoot);
    if (!onFoot) { this.setHud(''); return; }
    let nearest = -1, best = 12.25;
    for (let i = 0; i < this.placed.length; i++) {
      const dd = (this.placed[i].x - p.x) ** 2 + (this.placed[i].z - p.z) ** 2;
      if (dd < best) { best = dd; nearest = i; }
    }
    if (nearest >= 0 && interact?.offer) interact.offer({
      id: 'gas-can-chain-light', x: this.placed[nearest].x, y: 1.2, z: this.placed[nearest].z, r: 3.5, priority: 9, hold: 0.5,
      label: `Light one can - ${this.placed.length} placed, chain pays ${this.placed.length * this.placed.length * PER_CAN} dollars`,
      act: () => this.lightCan(nearest),
    });
    if (this.placed.length < MAX_CANS && interact?.offer) interact.offer({
      id: 'gas-can-chain-place', x: p.x, y: 1, z: p.z, r: 3.5, priority: 6,
      label: `Place a can - ${this.placed.length}/${MAX_CANS} (within 9 m of the next)`,
      act: () => this.placeCan(),
    });
    if (this.placed.length > 0 && interact?.offer) interact.offer({
      id: 'gas-can-chain-clear', x: p.x, y: 1, z: p.z, r: 3.5, priority: 4,
      label: 'Pick up all cans',
      act: () => this.clearCans(),
    });
    this.setHud(`PLACE CANS ${this.placed.length}/${MAX_CANS} - light one when the street looks right`);
  }

  debug() {
    return { state: this.state, placed: this.placed.length, chain: this.chain, cars: this.carCount, visible: this.group.visible };
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.cans?.dispose();
    this.placeRing.remove();
    this.startRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.flameGeo?.dispose();
    this.flameMat.dispose();
    this.hud?.remove();
    delete (this.game as any).gasCanChainReaction;
  }
}
