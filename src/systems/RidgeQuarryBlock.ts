import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import type { Vehicle } from '../entities/Vehicle';

const CX = -990, CZ = -1210; // flat ground 90 m off Mount Havoc Road (it stood on the road: cart across both lanes)
const FACE_X = CX - 12, YARD_X = CX + 12;
const NEED = 4, SHIFT_LEN = 300;
const COL_UNCUT = 0x9a8a72, COL_LOW = 0x4fc46a, COL_HIGH = 0xff5a3c, COL_STACK = 0xd8c9a8;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Block { x: number; y: number; z: number; state: 'uncut' | 'low' | 'rolling' | 'loaded' | 'gone'; roll: number; }

export class RidgeQuarryBlock implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private live = new THREE.Group();
  private disposed = false;
  private blocks: Block[] = [];
  private batch: InstBatch | null = null;
  private restRing: InstHandle;
  private yardRing: InstHandle;
  private cutOrb: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb13c', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private shift = false;
  private timeLeft = 0;
  private stacked = 0;
  private loaded = 0;
  private cart: Vehicle | null = null;
  private cartFallback: THREE.Group | null = null;
  private tickAcc = 0;
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).ridgeQuarryBlock = this;
    this.group.name = 'ridge-quarry-block';
    this.live.name = 'ridge-quarry-block-live';
    this.live.visible = false;
    game.gfx.scene.add(this.group);
    this.group.add(this.live);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    props.add(this.group, 'sign', { x: CX, y: this.gy(CX, CZ), z: CZ, text: 'BLOCK', color: 0xffb13c });
    this.restRing = inst.add('ring', { x: CX, y: this.gy(CX, CZ) + 0.1, z: CZ, scale: 3, color: 0xffb13c, owner: this.group });
    this.build();
    this.yardRing = inst.add('ring', { x: YARD_X, y: this.gy(YARD_X, CZ) + 0.1, z: CZ, scale: 4, color: 0x4fc46a, owner: this.live });
    this.cutOrb = inst.add('orb', { x: FACE_X, y: this.gy(FACE_X, CZ) + 3, z: CZ, scale: 0.35, color: 0xffd23f, owner: this.live, visible: false });
    this.batch = inst.batch('box', NEED + 8, { owner: this.live, base: new THREE.Matrix4().makeScale(1.7, 1.7, 1.7) });
    this.resetBlocks();
  }

  private gy(x: number, z: number): number {
    try { const y = game_city(this.game, x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 90;
  }

  private build() {
    // stepped rock face on the west slope, merged into one mesh per material
    const rock: THREE.BufferGeometry[] = [], dirt: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 8; i++) {
      const z = CZ - 11.9 + i * 3.4, y = this.gy(FACE_X - 1, z);
      const g = new THREE.BoxGeometry(3.2, 5.5, 3).toNonIndexed();
      g.translate(FACE_X - 1.6, y + 1.2, z); rock.push(g);
      const d = new THREE.BoxGeometry(4.4, 1.1, 3.4).toNonIndexed();
      d.translate(FACE_X, y - 0.4, z); dirt.push(d);
    }
    const rockGeo = mergeGeometries(rock, false); rock.forEach((g) => g.dispose());
    if (rockGeo) { this.myGeos.push(rockGeo); const m = new THREE.Mesh(rockGeo, mats.std({ color: 0x7d7468, roughness: 0.95 })); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.live.add(m); }
    const dirtGeo = mergeGeometries(dirt, false); dirt.forEach((g) => g.dispose());
    if (dirtGeo) { this.myGeos.push(dirtGeo); const m = new THREE.Mesh(dirtGeo, mats.std({ color: 0x6b4f33, roughness: 1 })); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.live.add(m); }
    const trackY = this.gy(CX, CZ);
    props.add(this.live, 'gantry', { x: CX, z: CZ - 8, y: trackY, text: 'QUARRY', color: 0xffb13c });
    props.add(this.live, 'neon', { x: CX, y: trackY + 4.4, z: CZ + 7, text: 'QUARRY', color: 0xffb13c });
    props.add(this.live, 'crates', { x: CX + 6, y: this.gy(CX + 6, CZ + 6), z: CZ + 6, rotY: 0.3, color: 0x8a6a40 });
    props.add(this.live, 'crates', { x: YARD_X + 5, y: this.gy(YARD_X + 5, CZ - 6), z: CZ - 6, rotY: -0.25, color: 0x8a6a40 });
    props.add(this.live, 'barrels', { x: CX - 6, y: this.gy(CX - 6, CZ + 5), z: CZ + 5, color: 0xb03030 });
    props.add(this.live, 'cones', { x: FACE_X + 3, y: this.gy(FACE_X + 3, CZ - 9), z: CZ - 9, rotY: Math.PI / 2, color: 0xff6a2a });
    props.add(this.live, 'lamp', { x: CX + 4, y: trackY, z: CZ - 4, color: 0xffe0a0 });
    props.add(this.live, 'floodlight', { x: YARD_X - 5, y: this.gy(YARD_X - 5, CZ + 7), z: CZ + 7, rotY: Math.PI, color: 0xfff2cc });
    props.add(this.live, 'bench', { x: CX - 4, y: this.gy(CX - 4, CZ + 8), z: CZ + 8, rotY: 0.2 });
  }

  private resetBlocks() {
    this.blocks.length = 0;
    for (let i = 0; i < 8; i++) {
      const z = CZ - 11.9 + i * 3.4;
      this.blocks.push({ x: FACE_X, y: this.gy(FACE_X, z), z, state: 'uncut', roll: 0 });
    }
    this.syncBlocks();
  }

  private syncBlocks() {
    if (!this.batch) return;
    if (!this.shift) { for (let i = 0; i < NEED + 8; i++) { _m.makeScale(0, 0, 0); this.batch.setMatrixAt(i, _m); } return; }
    for (let i = 0; i < 8; i++) {
      const b = this.blocks[i];
      if (!b || b.state === 'gone' || b.state === 'loaded') { _m.makeScale(0, 0, 0); this.batch.setMatrixAt(i, _m); continue; }
      _m.makeTranslation(b.x, b.y + 0.9 + Math.sin(b.roll * 9) * 0.15, b.z);
      this.batch.setMatrixAt(i, _m);
      this.batch.setColorAt(i, _c.setHex(b.state === 'low' ? COL_LOW : b.state === 'rolling' ? COL_HIGH : COL_UNCUT));
    }
    for (let i = 0; i < NEED; i++) {
      const on = i < this.stacked;
      const x = YARD_X - 1.6 + (i % 2) * 2, z = CZ - 1.2 + Math.floor(i / 2) * 2.2, y = this.gy(YARD_X, CZ);
      _m.makeScale(0, 0, 0);
      if (on) _m.makeTranslation(x, y + 0.9, z);
      this.batch.setMatrixAt(8 + i, _m);
      this.batch.setColorAt(8 + i, _c.setHex(COL_STACK));
    }
  }

  private spawnCart() {
    if (this.cart && !this.cart.destroyed) return;
    const kind = 'truck' in VEHICLE_SPECS ? 'truck' : 'van';
    try {
      const v = (this.game as any).spawnVehicle?.(kind, new THREE.Vector3(CX, this.gy(CX, CZ - 13) + 1, CZ - 13), 0, 0xd8a02c);
      if (v) { this.cart = v; return; }
    } catch { /* fallback below */ }
    if (!this.cartFallback) {
      const g = new THREE.Group();
      const geo = new THREE.BoxGeometry(2.4, 1.2, 4.6); this.myGeos.push(geo);
      const body = new THREE.Mesh(geo, mats.std({ color: 0xd8a02c, roughness: 0.5, metalness: 0.4 }));
      body.position.y = 1; body.castShadow = false; g.add(body);
      g.position.set(CX, this.gy(CX, CZ - 13), CZ - 13);
      this.cartFallback = g; this.live.add(g);
    }
  }

  busy(): boolean { return this.shift; }

  start() { this.startShift(); }

  private startShift() {
    if (this.shift || this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (h < 7 || h >= 17) { this.game.hud.toast('QUARRY CLOSED', 'Open 07:00 to 17:00'); return; }
    this.shift = true; this.timeLeft = SHIFT_LEN; this.stacked = 0; this.loaded = 0;
    this.resetBlocks(); this.spawnCart();
    this.game.bus.emit('mission', { kind: 'start', id: 'ridge-quarry-block', text: 'Cut low, load, stack 4 blocks' });
    this.game.hud.toast('SHIFT STARTED', 'Duck to cut low - standing cuts roll');
  }

  stop() { if (this.shift) this.endShift(false, 'Shift ended'); }

  private endShift(ok: boolean, why: string) {
    this.shift = false; this.setHud('');
    if (this.cart && !this.cart.destroyed && this.game.player?.vehicle !== this.cart) { try { this.game.removeVehicle(this.cart); } catch { /* already gone */ } }
    this.cart = null;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'ridge-quarry-block' });
    this.game.hud.toast(ok ? 'STACK COMPLETE' : 'SHIFT OVER', why);
    if (ok) this.game.bus.emit('cash', { amount: PAY.job, reason: 'quarry stack' });
    this.resetBlocks();
  }

  private cut(b: Block) {
    const low = !!this.game.player?.crouch && !this.game.player?.vehicle;
    if (low) {
      b.state = 'low';
      this.game.hud.toast('LOW CUT', 'Block stays - load it');
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/slide_001.ogg', { volume: 0.4, position: new THREE.Vector3(b.x, b.y + 1, b.z) });
    } else {
      b.state = 'rolling'; b.roll = 0;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('HIGH CUT', '-10 seconds: block rolls!');
    }
    this.syncBlocks();
  }

  private load(b: Block) {
    b.state = 'loaded'; this.loaded++;
    this.game.hud.toast('BLOCK LOADED', `${this.loaded} on the cart - drive to the yard`);
    this.syncBlocks();
  }

  private stack() {
    if (this.loaded <= 0 || this.stacked >= NEED) return;
    this.loaded--; this.stacked++;
    this.game.hud.toast('BLOCK STACKED', `${this.stacked} of ${NEED} high`);
    if (this.stacked >= NEED) this.endShift(true, `+${PAY.job} dollars`);
    else this.syncBlocks();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > 300 * 300) { this.group.visible = false; return; }
    this.group.visible = true;
    this.live.visible = this.shift;
    const d = Math.min(dt, 0.05);
    const p = this.game.player?.position;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 7 && hour < 17;

    if (this.shift) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.endShift(false, 'Time ran out'); }
      else this.setHud(`QUARRY ${this.stacked}/${NEED} stacked  ${Math.ceil(this.timeLeft)}s  loaded ${this.loaded}`);
      // 10 Hz: rolling blocks + cut marker only while a shift is live
      this.tickAcc += d;
      if (this.tickAcc >= 0.1) {
        this.tickAcc = 0;
        let rolling = false;
        for (const b of this.blocks) {
          if (b.state === 'rolling') {
            rolling = true; b.roll += 0.1;
            b.x -= 0.9; b.y = this.gy(b.x, b.z);
            if (b.roll > 1.2) {
              b.state = 'gone'; this.timeLeft = Math.max(0, this.timeLeft - 10);
              this.game.hud.toast('BLOCK LOST', '-10 seconds: it rolled off the face');
            }
          }
        }
        if (rolling) this.syncBlocks();
        // mark the nearest uncut block the player stands by
        let best: Block | null = null, bd = 25;
        if (p && !this.game.player?.vehicle) for (const b of this.blocks) {
          if (b.state !== 'uncut') continue;
          const dd = (p.x - b.x) ** 2 + (p.z - b.z) ** 2;
          if (dd < bd) { bd = dd; best = b; }
        }
        if (best) { this.cutOrb.set(best.x, this.gy(best.x, best.z) + 3, best.z, 0.35); this.cutOrb.setVisible(true); }
        else this.cutOrb.setVisible(false);
      }
    } else {
      this.setHud('');
      this.cutOrb.setVisible(false);
    }

    if (p && (dx * dx + dz * dz) < 260 * 260) this.game.frameBlips.push(this.blip);

    // one dynamic offer: context decides what it says
    const interact = (this.game as any).interact;
    if (!interact || !p || this.game.dead) return;
    const near = (x: number, z: number, r: number) => (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
    if (!this.shift) {
      if (open && near(CX, CZ, 6)) interact.offer({ id: 'quarry-start', x: CX, y: this.gy(CX, CZ) + 1, z: CZ, r: 6, priority: 3, vehicleOk: true, label: `Start quarry shift - ${PAY.job} dollars`, act: () => this.startShift() });
      return;
    }
    // cut / load: nearest block in range (cut needs feet, load works from the cart)
    let best: Block | null = null, bd = 36;
    for (const b of this.blocks) {
      if (b.state !== 'uncut' && b.state !== 'low') continue;
      const dd = (p.x - b.x) ** 2 + (p.z - b.z) ** 2;
      if (dd < bd) { bd = dd; best = b; }
    }
    if (best) {
      if (best.state === 'uncut' && !this.game.player?.vehicle)
        interact.offer({ id: 'quarry-cut', x: best.x, y: best.y + 1, z: best.z, r: 6, priority: 4, label: this.game.player?.crouch ? 'Cut LOW - block stays' : 'Cut HIGH - block will roll!', act: () => this.cut(best!) });
      else if (best.state === 'low')
        interact.offer({ id: 'quarry-load', x: best.x, y: best.y + 1, z: best.z, r: 6, priority: 4, vehicleOk: true, label: 'Load block on cart', act: () => this.load(best!) });
      return;
    }
    if (this.loaded > 0 && near(YARD_X, CZ, 6))
      interact.offer({ id: 'quarry-stack', x: YARD_X, y: this.gy(YARD_X, CZ) + 1, z: CZ, r: 6, priority: 4, vehicleOk: true, label: `Stack block (${this.stacked}/${NEED})`, act: () => this.stack() });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.shift, visible: this.group.visible, stacked: this.stacked, loaded: this.loaded, timeLeft: Math.ceil(this.timeLeft), blocks: this.blocks.length };
  }

  dispose() {
    this.disposed = true;
    this.shift = false;
    if (this.cart && !this.cart.destroyed && this.game.player?.vehicle !== this.cart) { try { this.game.removeVehicle(this.cart); } catch { /* already gone */ } }
    this.cart = null;
    this.batch?.dispose(); this.batch = null;
    this.restRing?.remove(); this.yardRing?.remove(); this.cutOrb?.remove();
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    delete (this.game as any).ridgeQuarryBlock;
  }
}

function game_city(game: Game, x: number, z: number): number {
  return (game as any).city?.heightAt?.(x, z) ?? 90;
}
