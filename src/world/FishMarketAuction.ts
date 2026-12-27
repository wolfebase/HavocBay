/**
 * S664 - Fish Market Auction: bid before the ice melts.
 * Extends the Tidewater Fish Market at (-287, 41) (verified in RoomFishMarket.ts: hall centre
 * (-287, 41), north door (-287, 34), auction podium inside). The dockside auction ring sits
 * just outside the north door: 5 crates on ice, 3 minutes on the clock. Hold-to-bid at a
 * crate (PAY.petty each); a rival buyer outbids you 30% of the time. Win 3+ crates and
 * haul the catch for PAY.gig. One inst crate batch, one rival ped, idle work is near-zero.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -287, CZ = 41;
const RING_Z = CZ - 8.5; // 32.5: crate arc just outside the north door (z = 34)
const NEAR = 260;
const DURATION = 180;
const CRATES: { x: number; z: number; label: string }[] = [
  { x: CX - 8, z: RING_Z + 0.5, label: 'mackerel' },
  { x: CX - 4, z: RING_Z - 0.5, label: 'cod' },
  { x: CX, z: RING_Z - 0.8, label: 'herring' },
  { x: CX + 4, z: RING_Z - 0.5, label: 'shrimp' },
  { x: CX + 8, z: RING_Z + 0.5, label: 'crab' },
];

export class FishMarketAuction implements System {
  static anchor = { x: CX, z: RING_Z, r: 45 };
  private group = new THREE.Group();
  private crates!: InstBatch;
  private ring: ReturnType<typeof inst.add>;
  private bannerMat = mats.unique({ color: 0x14524f, emissive: 0x7fe8ff, emissiveIntensity: 0.7, roughness: 0.6 });
  private rival: CharacterModel;
  private rivalPhase = 0;
  private rivalTarget = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: RING_Z, color: '#7fe8ff', size: 9 };
  private state: Array<'pending' | 'won' | 'lost'> = ['pending', 'pending', 'pending', 'pending', 'pending'];
  private active = false;
  private endsAt = 0;
  private nextAt = 0;
  private spent = 0;
  private disposed = false;
  private dummy = new THREE.Matrix4();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).fishMarketAuction = this;
    this.group.name = 'fish-market-auction';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.crates = inst.batch('box', CRATES.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.15, 0.72, 1.15) });
    for (let i = 0; i < CRATES.length; i++) {
      this.dummy.makeRotationY((i % 3 - 1) * 0.12);
      this.dummy.setPosition(CRATES[i].x, 0.42, CRATES[i].z);
      this.crates.setMatrixAt(i, this.dummy);
      this.crates.setColorAt(i, this.col.setHex(0x8a6238));
    }
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: RING_Z, scale: 9.5, color: 0xffd23f, owner: this.group });
    this.rival = new CharacterModel(MODELS.man);
    this.rival.applyLook(randomLook('worker', false, () => 0.3 + this.rivalPhase * 0.1));
    this.rival.object.position.set(CX - 6, 0, RING_Z + 2.4);
    this.rival.object.rotation.y = Math.PI;
    this.rival.object.visible = false;
    this.rival.whenReady.then(() => this.rival.play('idle', 0)).catch(() => {});
    this.group.add(this.rival.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#cfeeff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'fishauction', name: 'FISH AUCTION', glyph: 'F', bg: '#14524f',
        rows: () => [
          { t: 'Fish Market Auction', s: this.active ? `${this.won()} won - ${Math.max(0, Math.ceil(this.endsAt - this.game.time))}s left` : 'Outside the north door at -287, 34', c: '#7fe8ff' },
          { t: this.active ? 'Auction running' : 'Enter the auction', s: this.active ? `${this.won()}/3 needed` : `${PAY.gig} dollars for 3+ crates`, act: () => this.enter() },
        ],
      });
    }
  }

  private won() { let n = 0; for (const s of this.state) if (s === 'won') n++; return n; }
  private lost() { let n = 0; for (const s of this.state) if (s === 'lost') n++; return n; }
  busy() { return this.active; }

  private build() {
    const wood: THREE.BufferGeometry[] = [];
    const teal: THREE.BufferGeometry[] = [];
    const add = (list: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number) => {
      const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
      g.translate(x, y, z);
      list.push(g);
    };
    // ice slabs under the crates + a low auction table on the east side
    for (const c of CRATES) add(teal, c.x, 0.06, c.z, 1.6, 0.12, 1.6);
    add(wood, CX + 11, 0.45, RING_Z, 2.4, 0.9, 1.1);
    add(wood, CX + 11, 0.96, RING_Z, 2.6, 0.08, 1.3);
    // banner poles and crossbar over the ring
    add(wood, CX - 10, 1.7, RING_Z + 1.2, 0.18, 3.4, 0.18);
    add(wood, CX + 10, 1.7, RING_Z + 1.2, 0.18, 3.4, 0.18);
    add(wood, CX, 3.35, RING_Z + 1.2, 20.4, 0.16, 0.16);
    for (const [list, mat] of [[wood, mats.std({ color: 0x8a6238, roughness: 0.85 })], [teal, mats.std({ color: 0x1a6a6a, roughness: 0.5 })]] as const) {
      const geo = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const banner = new THREE.Mesh(new THREE.PlaneGeometry(18.5, 1.05), this.bannerMat);
    banner.position.set(CX, 2.75, RING_Z + 1.2);
    banner.rotation.y = Math.PI;
    banner.castShadow = false;
    this.group.add(banner);
  }

  private marketOpen(): boolean {
    const fm = (this.game as any).fishmarket;
    if (!fm || typeof fm.debug !== 'function') return true; // streamed without the hall: stay playable
    try { const d = fm.debug(); return d?.active !== false; } catch { return true; }
  }

  private enter() {
    if (this.disposed || this.active) return;
    if (this.game.time < this.nextAt) { this.game.bus.emit('toast', { big: 'AUCTION', small: 'The next lot goes up in a moment' }); return; }
    if (this.game.player.cash < PAY.petty) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `${PAY.petty} dollars per bid` }); return; }
    if (!this.marketOpen()) { this.game.bus.emit('toast', { big: 'SHUTTERS DOWN', small: 'The fish market opens 05:00-22:00' }); return; }
    this.active = true; this.endsAt = this.game.time + DURATION; this.spent = 0;
    for (let i = 0; i < this.state.length; i++) {
      this.state[i] = 'pending';
      this.crates.setColorAt(i, this.col.setHex(0x8a6238));
    }
    this.rival.object.visible = true;
    this.rivalTarget = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'fish-market-auction', text: 'Win 3 of 5 crates before the ice melts' });
    this.game.bus.emit('toast', { big: 'AUCTION LIVE', small: `3 minutes - hold to bid ${PAY.petty} dollars per crate` });
    this.playSound();
  }

  private bid(i: number) {
    if (!this.active || this.state[i] !== 'pending') return;
    if (this.game.player.cash < PAY.petty) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `${PAY.petty} dollars per bid` }); return; }
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'fish auction bid' });
    this.spent += PAY.petty;
    if (Math.random() < 0.3) {
      this.state[i] = 'lost';
      this.crates.setColorAt(i, this.col.setHex(0xcc3333));
      this.game.bus.emit('toast', { big: 'OUTBID', small: `The rival takes the ${CRATES[i].label} crate` });
    } else {
      this.state[i] = 'won';
      this.crates.setColorAt(i, this.col.setHex(0x3cdc5a));
      this.game.bus.emit('toast', { big: 'CRATE WON', small: `${CRATES[i].label} crate yours - ${this.won()} of 3 needed` });
      this.playSound();
    }
    if (this.won() + this.lost() >= CRATES.length) this.finish();
  }

  private finish() {
    if (!this.active) return;
    this.active = false;
    this.nextAt = this.game.time + 15;
    this.rival.object.visible = false;
    const w = this.won();
    if (w >= 3) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'fish auction haul' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'fish-market-auction' });
      this.game.bus.emit('toast', { big: 'HAUL LANDED', small: `${w} crates - +${PAY.gig} dollars (spent ${this.spent})` });
      this.playSound();
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'fish-market-auction' });
      this.game.bus.emit('toast', { big: 'ICE MELTED', small: `Only ${w} of 3 crates - spent ${this.spent} dollars` });
    }
    this.setHud('');
  }

  private playSound() {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, RING_Z) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - RING_Z) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.bannerMat.emissiveIntensity = 0.6 + Math.sin(this.game.time * 2.2) * 0.25;
    if (this.active) {
      if (this.game.time >= this.endsAt) { this.finish(); }
      else {
        const left = Math.ceil(this.endsAt - this.game.time);
        this.setHud(`FISH AUCTION - ${left}s left - won ${this.won()}/3 - lost ${this.lost()} - spent ${this.spent} dollars`);
        if (left <= 30) this.ring.setColor(0xff4444); else this.ring.setColor(0xffd23f);
        this.ring.set(CX, 0.06, RING_Z, 9.5 + Math.sin(this.game.time * 3) * 0.3);
        this.game.frameBlips.push(this.blip);
        const p = this.game.player.position;
        if (!this.game.player.vehicle && !this.game.dead) {
          for (let i = 0; i < CRATES.length; i++) {
            if (this.state[i] !== 'pending') continue;
            const dx = p.x - CRATES[i].x, dz = p.z - CRATES[i].z;
            if (dx * dx + dz * dz < 7.5) {
              (this.game as any).interact?.offer({
                id: `fish-auction-crate-${i}`, x: CRATES[i].x, y: 1, z: CRATES[i].z, r: 3.2, priority: 4, hold: 1,
                label: `Bid on ${CRATES[i].label} crate - ${PAY.petty} dollars`,
                act: () => this.bid(i),
              });
              break;
            }
          }
        }
        // rival buyer paces between crates, eyeing the next lot
        if (Math.abs(cam.x - CX) < 130 && Math.abs(cam.z - RING_Z) < 130) {
          this.rivalPhase += dt;
          const target = CRATES[this.rivalTarget % CRATES.length];
          const o = this.rival.object;
          const dx = target.x + 1.6 - o.position.x, dz = target.z + 1.6 - o.position.z;
          const d2 = dx * dx + dz * dz;
          if (d2 > 1.2) {
            const d = Math.sqrt(d2);
            o.position.x += (dx / d) * dt * 1.6;
            o.position.z += (dz / d) * dt * 1.6;
            o.rotation.y = Math.atan2(dx, dz);
            if (Math.random() < 0.005) this.rivalTarget++;
          } else if (Math.random() < 0.01) this.rivalTarget++;
          this.rival.update(dt);
        }
      }
      return;
    }
    this.setHud('');
    this.ring.setColor(0xffd23f);
    this.ring.set(CX, 0.06, RING_Z, 9.5);
    if (this.game.time >= this.nextAt && !this.game.player.vehicle && !this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - RING_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'fish-auction-enter', x: CX, y: 1, z: RING_Z, r: 6, priority: 3,
          label: `Enter fish auction - win 3 crates for ${PAY.gig} dollars`,
          act: () => this.enter(),
        });
      }
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      won: this.won(), lost: this.lost(), crates: CRATES.length,
      left: this.active ? Math.max(0, Math.ceil(this.endsAt - this.game.time)) : 0,
      market: (this.game as any).fishmarket ? true : false,
      spent: this.spent,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.hud = null;
    this.crates.dispose();
    this.ring.remove();
    if (this.rival.object.parent) this.rival.object.parent.remove(this.rival.object);
    this.rival.object.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry?.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry?.dispose(); if (m.material === this.bannerMat) this.bannerMat.dispose(); } });
    delete (this.game as any).fishMarketAuction;
  }
}
