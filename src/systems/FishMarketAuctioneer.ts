import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -69, CZ = 205; // 13 m east of the x=-82 street; lots run along z on its pavement
const NEAR = 260;
const DURATION = 180;
const OPEN_H = 5, CLOSE_H = 11;
const LOTS = [
  { x: CX, z: CZ - 8, label: 'smoked salmon' },
  { x: CX, z: CZ - 4, label: 'fresh cod' },
  { x: CX, z: CZ, label: 'herring haul' },
  { x: CX, z: CZ + 4, label: 'tiger prawns' },
  { x: CX, z: CZ + 8, label: 'king crab' },
] as const;

type LotState = 'pending' | 'low' | 'done' | 'missed';

export class FishMarketAuctioneer implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private crates!: InstBatch;
  private ring: ReturnType<typeof inst.add>;
  private beam: ReturnType<typeof inst.add>;
  private bannerMat = mats.unique({ color: 0x1a4a5a, emissive: 0xffc23f, emissiveIntensity: 0.7, roughness: 0.6 });
  private ped: CharacterModel;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffc23f', size: 10 };
  private active = false;
  private disposed = false;
  private idx = 0;
  private endsAt = 0;
  private nextAt = 0;
  private earned = 0;
  private hammered = 0;
  private lots: LotState[] = LOTS.map(() => 'pending' as LotState);
  private premium: boolean[] = LOTS.map(() => false);
  private dummy = new THREE.Matrix4();
  private col = new THREE.Color();
  private best = 0;
  private pedPhase = 0;

  constructor(private game: Game) {
    (game as any).fishMarketAuctioneer = this;
    this.group.name = 'fish-market-auctioneer';
    game.gfx.scene.add(this.group);
    this.load();
    this.build();
    this.crates = inst.batch(prop('crateUnit'), LOTS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.25, 0.75, 1.25) });
    for (let i = 0; i < LOTS.length; i++) {
      this.dummy.makeRotationY((i % 3 - 1) * 0.1);
      this.dummy.setPosition(LOTS[i].x, 0.42, LOTS[i].z);
      this.crates.setMatrixAt(i, this.dummy);
      this.crates.setColorAt(i, this.col.setHex(0x8a6238));
    }
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 9.5, color: 0xffc23f, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.6, sy: 22, sz: 1.6, color: 0xffc23f, owner: this.group });
    this.beam.setVisible(false);
    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('worker', false, () => 0.4 + this.pedPhase * 0.07));
    this.ped.object.position.set(CX, 0, CZ + 12);
    this.ped.object.rotation.y = Math.PI;
    this.ped.object.visible = false;
    this.ped.whenReady.then(() => this.ped.play('idle', 0)).catch(() => {});
    this.group.add(this.ped.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe6a3;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'fishauctioneer', name: 'AUCTIONEER', glyph: 'A', bg: '#8a5a1a',
        rows: () => [
          { t: 'Fish Market Auctioneer', s: this.active ? `Lot ${Math.min(this.idx + 1, LOTS.length)} of ${LOTS.length} - ${Math.max(0, Math.ceil(this.endsAt - this.game.time))}s left` : `Open ${OPEN_H}:00-${CLOSE_H}:00 at ${CX}, ${CZ}`, c: '#ffc23f' },
          { t: this.active ? 'Auction running' : 'Start the auction', s: this.active ? `${this.hammered} hammered - earned ${this.earned} dollars` : `5 lots, ${PAY.job} dollars on finish`, act: () => this.start() },
        ],
      });
    }
  }

  busy() { return this.active; }

  private load() { try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-auctioneer') ?? '{}').best) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-auctioneer', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }

  private build() {
    const wood: THREE.BufferGeometry[] = [];
    const teal: THREE.BufferGeometry[] = [];
    const add = (list: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number) => {
      const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
      g.translate(x, y, z);
      list.push(g);
    };
    for (const lot of LOTS) add(teal, lot.x, 0.06, lot.z, 1.7, 0.12, 1.7);
    add(wood, CX, 0.55, CZ + 12, 1.2, 1.1, 2.6);
    add(wood, CX, 1.16, CZ + 12, 1.4, 0.1, 2.9);
    add(wood, CX, 1.7, CZ - 10, 0.18, 3.4, 0.18);
    add(wood, CX, 1.7, CZ + 10, 0.18, 3.4, 0.18);
    add(wood, CX, 3.35, CZ, 0.16, 0.16, 20.4);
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
    banner.position.set(CX, 2.75, CZ);
    banner.rotation.y = Math.PI / 2;
    banner.castShadow = false;
    this.group.add(banner);
  }

  private openNow(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private otherAuctionBusy(): boolean {
    const other = this.game.feature('FishMarketAuction');
    try { return other?.busy?.() === true || other?.debug?.()?.active === true; } catch { return false; }
  }

  private start() {
    if (this.disposed || this.active) return;
    if (!this.openNow()) { this.game.bus.emit('toast', { big: 'MARKET CLOSED', small: `Auctioneer works ${OPEN_H}:00-${CLOSE_H}:00` }); return; }
    if (this.game.time < this.nextAt) { this.game.bus.emit('toast', { big: 'AUCTION', small: 'The next auction goes up in a moment' }); return; }
    if (this.otherAuctionBusy()) { this.game.bus.emit('toast', { big: 'AUCTION BUSY', small: 'The main auction is already running' }); return; }
    this.active = true;
    this.idx = 0; this.earned = 0; this.hammered = 0;
    this.endsAt = this.game.time + DURATION;
    for (let i = 0; i < LOTS.length; i++) {
      this.lots[i] = 'pending';
      this.premium[i] = Math.random() < 0.2;
      this.crates.setColorAt(i, this.col.setHex(0x8a6238));
    }
    this.ped.object.visible = true;
    this.beam.setVisible(true);
    this.moveBeam();
    this.game.bus.emit('mission', { kind: 'start', id: 'fish-market-auctioneer', text: 'Hammer 5 fish lots before the clock runs out' });
    this.game.bus.emit('toast', { big: 'AUCTION LIVE', small: `3 minutes - hold to hammer each lot, ${PAY.petty} dollars per lot` });
    this.playSound();
  }

  private hammer() {
    if (!this.active || this.idx >= LOTS.length) return;
    const i = this.idx;
    if (this.lots[i] === 'low') { this.payLot(i, true); return; }
    if (this.lots[i] !== 'pending') return;
    if (!this.premium[i] && Math.random() < 0.35) {
      this.lots[i] = 'low';
      this.crates.setColorAt(i, this.col.setHex(0xff8844));
      this.game.bus.emit('toast', { big: 'LOW BID', small: `${LOTS[i].label}: the room is quiet - call it again to save the lot` });
      this.playSound();
      return;
    }
    this.payLot(i, false);
  }

  private payLot(i: number, recalled: boolean) {
    const pay = this.premium[i] ? PAY.petty * 2 : PAY.petty;
    this.lots[i] = 'done';
    this.hammered++;
    this.earned += pay;
    this.crates.setColorAt(i, this.col.setHex(this.premium[i] ? 0x33ccff : 0x3cdc5a));
    this.game.bus.emit('cash', { amount: pay, reason: 'auctioneer hammer' });
    this.game.bus.emit('toast', {
      big: this.premium[i] ? 'PREMIUM CATCH' : recalled ? 'SOLD ON RE-CALL' : 'SOLD',
      small: `${LOTS[i].label} - +${pay} dollars${this.premium[i] ? ' (double rate)' : ''} - ${this.hammered} of ${LOTS.length}`,
    });
    this.playSound();
    this.idx++;
    if (this.idx < LOTS.length) this.moveBeam();
    else this.finish(true);
  }

  private moveBeam() {
    const lot = LOTS[this.idx];
    this.beam.set(lot.x, 0, lot.z, 1.6);
    this.blip.x = lot.x; this.blip.z = lot.z;
  }

  private finish(completed: boolean) {
    if (!this.active) return;
    this.active = false;
    this.nextAt = this.game.time + 15;
    this.ped.object.visible = false;
    this.beam.setVisible(false);
    this.setHud('');
    if (completed) {
      if (this.hammered > this.best) { this.best = this.hammered; this.save(); }
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'auctioneer job payout' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'fish-market-auctioneer' });
      this.game.bus.emit('toast', { big: 'AUCTION BANKED', small: `All ${LOTS.length} lots - +${PAY.job} dollars job payout (lots earned ${this.earned})` });
      this.playSound();
    } else {
      for (let i = this.idx; i < LOTS.length; i++) if (this.lots[i] !== 'done') { this.lots[i] = 'missed'; this.crates.setColorAt(i, this.col.setHex(0xcc3333)); }
      this.game.bus.emit('mission', { kind: 'fail', id: 'fish-market-auctioneer' });
      this.game.bus.emit('toast', { big: 'GAVEL DOWN', small: `Time up - ${this.hammered} of ${LOTS.length} hammered, no job payout` });
    }
  }

  private playSound() {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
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
    if (!near) return;
    this.bannerMat.emissiveIntensity = 0.6 + Math.sin(this.game.time * 2.2) * 0.25;
    if (this.active) {
      if (this.game.time >= this.endsAt) { this.finish(false); return; }
      const left = Math.ceil(this.endsAt - this.game.time);
      const lot = LOTS[Math.min(this.idx, LOTS.length - 1)];
      const low = this.lots[this.idx] === 'low';
      this.setHud(`AUCTIONEER - lot ${Math.min(this.idx + 1, LOTS.length)}/${LOTS.length} ${lot.label}${low ? ' - LOW BID, CALL IT AGAIN' : this.premium[this.idx] ? ' - premium catch' : ''} - ${left}s - hammered ${this.hammered} - earned ${this.earned} dollars`);
      this.ring.setColor(left <= 30 ? 0xff4444 : 0xffc23f);
      this.ring.set(CX, 0.06, CZ, 9.5 + Math.sin(this.game.time * 3) * 0.3);
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead) {
        const ldx = p.x - lot.x, ldz = p.z - lot.z;
        if (ldx * ldx + ldz * ldz < 16) {
          (this.game as any).interact?.offer({
            id: 'auctioneer-hammer', x: lot.x, y: 1, z: lot.z, r: 4, priority: 5, hold: 1,
            label: low ? `Call it again - ${lot.label} (${PAY.petty} dollars)` : `Hammer ${lot.label} - ${this.premium[this.idx] ? PAY.petty * 2 : PAY.petty} dollars`,
            act: () => this.hammer(),
          });
        }
      }
      if (Math.abs(dx) < 130 && Math.abs(dz) < 130) {
        this.pedPhase += dt;
        const o = this.ped.object;
        const targetX = CX, targetZ = CZ + 12;
        o.position.x += (targetX - o.position.x) * Math.min(1, dt * 2);
        o.position.z += (targetZ - o.position.z) * Math.min(1, dt * 2);
        o.rotation.y = Math.atan2(p.x - o.position.x, p.z - o.position.z);
        this.ped.update(dt);
      }
      return;
    }
    this.setHud(this.openNow() ? '' : `FISH MARKET AUCTIONEER - closed, back ${OPEN_H}:00-${CLOSE_H}:00`);
    this.ring.setColor(0xffc23f);
    this.ring.set(CX, 0.06, CZ, 9.5);
    if (this.game.time >= this.nextAt && this.openNow() && !this.game.player.vehicle && !this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'auctioneer-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Start fish auction - 5 lots, ${PAY.job} dollars on finish`,
          act: () => this.start(),
        });
      }
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, lot: this.idx, hammered: this.hammered, earned: this.earned, best: this.best, open: this.openNow(), left: this.active ? Math.max(0, Math.ceil(this.endsAt - this.game.time)) : 0 };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.hud = null;
    this.crates.dispose();
    this.ring.remove();
    this.beam.remove();
    if (this.ped.object.parent) this.ped.object.parent.remove(this.ped.object);
    this.ped.object.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry?.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry?.dispose(); if (m.material === this.bannerMat) this.bannerMat.dispose(); } });
    delete (this.game as any).fishMarketAuctioneer;
  }
}
