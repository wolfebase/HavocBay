import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHintCap } from '../ui/KeyHint';

const CX = 1360, CZ = -600;
const NEAR = 300;
const LOT_SECS = 20;
const GAP_SECS = 4;
const RUN_SECS = 300;
const STEPS = [PAY.petty, PAY.job, PAY.gig];

interface Lot { name: string; start: number; resale: number; petty: boolean; x: number; z: number; y: number; }
interface Bidder { model: CharacterModel; x: number; z: number; y: number; }

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class LiveAuctionSnipe implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = 42.1;
  private lots: Lot[] = [];
  private bidders: Bidder[] = [];
  private rings: InstHandle[] = [];
  private timerBeam!: InstHandle;
  private podiumRing!: InstHandle;
  private hammer!: THREE.Group;
  private hammerMat = mats.unique({ color: 0x8a5a2a, roughness: 0.6, emissive: 0xffd23f, emissiveIntensity: 0.25 });
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private running = false;
  private runLeft = 0;
  private lotIdx = 0;
  private phase: 'live' | 'gap' = 'live';
  private phaseLeft = LOT_SECS;
  private price = 0;
  private leader = -1; // -1 none, 0 player, 1 rival
  private stepIdx = 1;
  private wins = 0;
  private rivalT = 3;
  private rivalTick = 0;
  private rivalBids = 0;
  private selCd = 0;
  private kick = 0;
  private lastRingCol: number[] = [];
  private lastBeamKey = '';

  constructor(private game: Game) {
    (game as any).liveAuctionSnipe = this;
    this.group.name = 'live-auction-snipe';
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'auction', name: 'AUCTION', glyph: 'A', bg: '#8a6d1f',
      rows: () => [
        { t: 'Live Auction Snipe', s: this.running ? `Lot ${this.lotIdx + 1}/5 - ${this.phaseLeft.toFixed(0)}s left` : `Open 11:00-21:00 - entry ${PAY.petty} dollars`, c: '#ffd23f' },
        { t: this.running ? 'Bidding live' : 'Enter the auction', s: this.running ? 'Stick picks step, tap the prompt to bid' : `Win 3 lots pays ${PAY.job} dollars`, act: () => this.start() },
      ],
    });
    game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.end(false); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  }

  private build() {
    this.lots = [
      { name: 'Pocket Watch', start: PAY.petty, resale: 160, petty: true, x: CX - 14, z: CZ - 6, y: 0 },
      { name: 'Brass Telescope', start: PAY.job, resale: 420, petty: false, x: CX - 7, z: CZ - 7, y: 0 },
      { name: 'Film Camera', start: PAY.job, resale: 480, petty: false, x: CX, z: CZ - 8, y: 0 },
      { name: 'Race Helmet', start: PAY.gig, resale: 900, petty: false, x: CX + 7, z: CZ - 7, y: 0 },
      { name: 'Jade Pendant', start: PAY.gig, resale: 1200, petty: false, x: CX + 14, z: CZ - 6, y: 0 },
    ];
    for (const l of this.lots) l.y = this.ground(l.x, l.z);
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      const g = tint(geo, hex); g.translate(x, y, z); parts.push(g);
    };
    // clearing mat + podium + gavel block + plinths + lot pieces, one merged mesh
    add(new THREE.BoxGeometry(38, 0.12, 16), CX, this.gy + 0.06, CZ - 2, 0x6a5a3e);
    add(new THREE.BoxGeometry(3.2, 1.15, 1.6), CX, this.gy + 0.58, CZ + 3.2, 0x7a4a22); // podium desk
    add(new THREE.BoxGeometry(3.6, 0.14, 2.0), CX, this.gy + 1.22, CZ + 3.2, 0x4a2e14);
    add(new THREE.BoxGeometry(0.7, 0.22, 0.45), CX - 0.8, this.gy + 1.4, CZ + 3.3, 0x2e1c0c); // gavel block
    add(new THREE.CylinderGeometry(0.16, 0.16, 0.5, 10), CX - 0.8, this.gy + 1.55, CZ + 3.3, 0x8a5a2a);
    const lotGeo: THREE.BufferGeometry[] = [
      new THREE.TorusGeometry(0.32, 0.09, 8, 16),
      new THREE.CylinderGeometry(0.12, 0.12, 1.1, 10),
      new THREE.BoxGeometry(0.7, 0.45, 0.3),
      new THREE.SphereGeometry(0.38, 12, 10),
      new THREE.OctahedronGeometry(0.38),
    ];
    const lotHex = [0xd9b44a, 0xb08d3a, 0x333333, 0xc22e2e, 0x3aa76a];
    for (let i = 0; i < 5; i++) {
      const l = this.lots[i];
      add(new THREE.BoxGeometry(1.6, 0.9, 1.6), l.x, l.y + 0.45, l.z, 0x8a6a3a);
      add(new THREE.BoxGeometry(1.8, 0.12, 1.8), l.x, l.y + 0.96, l.z, 0x5a4020);
      add(new THREE.BoxGeometry(1.5, 0.08, 1.5), l.x, l.y + 0.06, l.z, 0xffd23f);
      const g = lotGeo[i].clone(); g.rotateX(Math.PI / 2);
      const gt = tint(g, lotHex[i]); gt.translate(l.x, l.y + 1.35, l.z); parts.push(gt);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.receiveShadow = true; mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // animated gavel (own mesh, bobs on every bid)
    this.hammer = new THREE.Group();
    const handleGeo = new THREE.CylinderGeometry(0.05, 0.05, 0.55, 8); this.geos.push(handleGeo);
    const handle = new THREE.Mesh(handleGeo, this.hammerMat); handle.position.y = 0.28;
    const headGeo = new THREE.BoxGeometry(0.34, 0.14, 0.14); this.geos.push(headGeo);
    const head = new THREE.Mesh(headGeo, this.hammerMat); head.position.y = 0.6;
    this.hammer.add(handle, head);
    this.hammer.position.set(CX - 0.8, this.gy + 1.55, CZ + 3.3);
    this.group.add(this.hammer);
    // markers
    for (const l of this.lots) this.rings.push(inst.add('ring', { x: l.x, y: l.y + 0.16, z: l.z, scale: 1.5, color: 0xffd23f, owner: this.group }));
    this.podiumRing = inst.add('ring', { x: CX, y: this.gy + 0.16, z: CZ + 3.2, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.timerBeam = inst.add('beam', { x: this.lots[0].x, y: this.lots[0].y + 1.2, z: this.lots[0].z, sx: 1.2, sy: 0.01, sz: 1.2, color: 0xffd23f, owner: this.group, visible: false });
    // dressing (R23)
    props.add(this.group, 'stage', { x: CX, y: this.ground(CX, CZ - 12), z: CZ - 12, rotY: 0, text: 'LIVE\nAUCTION', color: 0xffd23f });
    props.add(this.group, 'stall', { x: CX - 20, y: this.ground(CX - 20, CZ + 4), z: CZ + 4, rotY: 0.4, text: 'AUCTION\nENTRY', color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX + 21, y: this.ground(CX + 21, CZ + 2), z: CZ + 2, rotY: 0.3 });
    props.add(this.group, 'crates', { x: CX - 21, y: this.ground(CX - 21, CZ - 4), z: CZ - 4, rotY: -0.25 });
    props.add(this.group, 'lamp', { x: CX - 18, y: this.ground(CX - 18, CZ + 10), z: CZ + 10 });
    props.add(this.group, 'lamp', { x: CX + 18, y: this.ground(CX + 18, CZ + 10), z: CZ + 10 });
    props.add(this.group, 'floodlight', { x: CX - 19, y: this.ground(CX - 19, CZ - 11), z: CZ - 11, rotY: 0.6 });
    props.add(this.group, 'floodlight', { x: CX + 19, y: this.ground(CX + 19, CZ - 11), z: CZ - 11, rotY: -0.6 });
    // 5 bidders in an arc facing the podium
    for (let i = 0; i < 5; i++) {
      const x = CX - 12 + i * 6, z = CZ + 10;
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.13));
      const y = this.ground(x, z);
      m.object.position.set(x, y, z);
      m.object.rotation.y = Math.PI; // face -z toward podium
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.bidders.push({ model: m, x, z, y });
    }
  }

  private start() {
    if (this.running || this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (h < 11 || h >= 21) { this.game.hud.toast('CLOSED', 'Auction opens 11:00-21:00'); return; }
    if (!charge(this.game, PAY.petty, 'auction entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.running = true; this.runLeft = RUN_SECS; this.lotIdx = 0; this.wins = 0; this.stepIdx = 1;
    this.beginLot();
    this.game.bus.emit('mission', { kind: 'start', id: 'live-auction-snipe', text: 'Live Auction Snipe' });
    this.game.hud.toast('AUCTION', `${keyHintCap()} A/D picks a bid step, hold E to bid`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: { x: CX, y: 1, z: CZ } });
  }

  stop() { if (this.running) this.end(false); }

  private beginLot() {
    const l = this.lots[this.lotIdx];
    this.phase = 'live'; this.phaseLeft = LOT_SECS; this.price = l.start; this.leader = -1;
    this.rivalT = 2 + Math.random() * 4; this.rivalBids = 0; this.rivalTick = 0;
    this.timerBeam.set(l.x, l.y + 1.2, l.z, 1.2);
    this.timerBeam.setVisible(true);
  }

  private bid() {
    if (!this.running || this.phase !== 'live' || this.disposed) return;
    const l = this.lots[this.lotIdx];
    this.price += STEPS[this.stepIdx];
    this.leader = 0;
    this.rivalT = 2 + Math.random() * 4; this.rivalTick = 0; this.kick = 1;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55, position: { x: CX, y: 1, z: CZ } });
    const snipe = this.phaseLeft <= 4;
    this.game.hud.toast(snipe ? 'SNIPE!' : 'YOUR BID', `${l.name} - ${this.price} dollars`);
  }

  private rivalBid() {
    const l = this.lots[this.lotIdx];
    if (this.price >= l.resale - PAY.petty || this.rivalBids >= 4) { this.rivalT = 99; return; }
    this.price += Math.random() < 0.5 ? PAY.petty : PAY.job;
    this.leader = 1; this.rivalBids++; this.kick = 1;
    this.rivalT = 2 + Math.random() * 4;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.35, position: { x: CX, y: 1, z: CZ } });
  }

  private hammerDown() {
    const l = this.lots[this.lotIdx];
    this.kick = 1;
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.7, position: { x: CX, y: 1, z: CZ } });
    if (this.leader === 0) {
      const profit = l.resale - this.price;
      if (profit > 0) {
        this.wins++;
        this.game.bus.emit('cash', { amount: profit, reason: `auction ${l.name}` });
        this.game.hud.toast('SOLD TO YOU!', `${l.name} - profit ${profit} dollars`);
      } else if (l.petty && this.price > PAY.gig) {
        const lost = takeUpTo(this.game, -profit, 'auction overbid');
        this.game.hud.toast('OVERBID LOSS!', `${l.name} cost ${this.price} - resale ${l.resale}`);
        void lost;
      } else {
        const lost = takeUpTo(this.game, -profit, 'auction overbid');
        this.game.hud.toast('OVERBID!', `Profit ${profit} dollars on ${l.name}`);
        void lost;
      }
    } else if (this.leader === 1) {
      this.game.hud.toast('OUTBID!', `Rival took ${l.name} for ${this.price} dollars`);
    } else {
      this.game.hud.toast('NO SALE', `Nobody bid on ${l.name}`);
    }
    this.phase = 'gap'; this.phaseLeft = GAP_SECS;
    this.timerBeam.setVisible(false);
  }

  private end(ok: boolean) {
    if (!this.running) return;
    this.running = false; this.timerBeam.setVisible(false);
    if (this.wins >= 3) { this.game.bus.emit('cash', { amount: PAY.job, reason: 'auction 3 lots' }); this.game.hud.toast('AUCTION BONUS!', `3 lots - +${PAY.job} dollars`); }
    if (this.wins >= 5) { this.game.bus.emit('cash', { amount: PAY.score, reason: 'auction sweep' }); this.game.hud.toast('SWEEP!', `All 5 lots - +${PAY.score} dollars`); }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'live-auction-snipe' });
    if (this.wins < 3) this.game.hud.toast('AUCTION OVER', `${this.wins}/5 lots - win 3 for ${PAY.job} dollars`);
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.running; }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if ((cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < 16900) {
      for (const b of this.bidders) b.model.update(d);
    }
    if (this.kick > 0) {
      this.kick = Math.max(0, this.kick - d * 3);
      this.hammer.position.y = this.gy + 1.55 - Math.sin(this.kick * Math.PI) * 0.12;
    }
    const open = this.game.gfx.timeOfDay >= 11 && this.game.gfx.timeOfDay < 21;
    const p = this.game.player.position;
    if (!this.running) {
      if (open && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'auction-entry', x: CX, y: 1, z: CZ + 3.2, r: 6, priority: 3,
          label: `Live Auction - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
      }
      if (open) this.game.frameBlips.push(this.blip);
      this.setHud(''); this.refreshRings(-1);
      return;
    }
    this.runLeft -= d;
    if (this.runLeft <= 0) { this.end(this.wins >= 3); return; }
    this.game.frameBlips.push(this.blip);
    this.selCd -= d;
    let dir = 0;
    if (this.game.input.pressed('KeyA') || this.game.input.pressed('ArrowLeft')) dir = -1;
    else if (this.game.input.pressed('KeyD') || this.game.input.pressed('ArrowRight')) dir = 1;
    else if (this.selCd <= 0) dir = this.game.input.axis('KeyA', 'KeyD');
    if (dir !== 0 && this.phase === 'live') {
      this.selCd = 0.18;
      this.stepIdx = (this.stepIdx + dir + STEPS.length) % STEPS.length;
    }
    if (this.phase === 'live') {
      this.phaseLeft -= d;
      // 1 Hz rival logic
      this.rivalTick += d;
      if (this.rivalTick >= 1) {
        this.rivalTick = 0;
        this.rivalT -= 1;
        if (this.rivalT <= 0) this.rivalBid();
      }
      const l = this.lots[this.lotIdx];
      const key = `${this.lotIdx}|${Math.ceil(this.phaseLeft)}`;
      if (key !== this.lastBeamKey) {
        this.lastBeamKey = key;
        const frac = Math.max(0.01, this.phaseLeft / LOT_SECS);
        this.timerBeam.setTRS(l.x, l.y + 1.2, l.z, 1.2, frac * 4, 1.2);
        this.timerBeam.setColor(this.phaseLeft <= 4 ? 0xff3322 : this.phaseLeft <= 10 ? 0xffaa22 : 0xffd23f);
      }
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'auction-bid', x: CX, y: 1, z: CZ + 3.2, r: 6, priority: 9, hold: 0.6,
          label: `Bid +${STEPS[this.stepIdx]} - now ${this.price} dollars`,
          act: () => this.bid(),
        });
      }
      if (this.phaseLeft <= 0) this.hammerDown();
    } else {
      this.phaseLeft -= d;
      if (this.phaseLeft <= 0) {
        this.lotIdx++;
        if (this.lotIdx >= this.lots.length) this.end(this.wins >= 3);
        else this.beginLot();
      }
    }
    this.refreshRings(this.running ? this.lotIdx : -1);
    const l = this.lots[Math.min(this.lotIdx, 4)];
    if (this.phase === 'live') {
      const who = this.leader === 0 ? 'YOU lead' : this.leader === 1 ? 'rival leads' : 'no bids yet';
      this.setHud(`Lot ${this.lotIdx + 1}/5 ${l.name} - ${Math.ceil(this.phaseLeft)}s - ${this.price} dollars (${who}) - bid +${STEPS[this.stepIdx]} - won ${this.wins}`);
    } else {
      this.setHud(`Hammer down - next lot in ${Math.ceil(this.phaseLeft)}s - won ${this.wins}/5`);
    }
  }

  private refreshRings(active: number) {
    for (let i = 0; i < this.rings.length; i++) {
      const col = i === active ? 0xffd23f : 0x8a7a5a;
      if (this.lastRingCol[i] !== col) { this.lastRingCol[i] = col; this.rings[i].setColor(col); }
    }
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      lot: this.lotIdx, phase: this.phase, phaseLeft: Math.round(this.phaseLeft * 10) / 10,
      price: this.price, leader: this.leader, step: STEPS[this.stepIdx], wins: this.wins,
      runLeft: Math.max(0, Math.round(this.runLeft)),
    };
  }

  dispose() {
    this.disposed = true; this.running = false;
    this.game.gfx.scene.remove(this.group);
    for (const h of this.rings) h.remove();
    this.podiumRing?.remove(); this.timerBeam?.remove();
    for (const g of this.geos) g.dispose();
    this.hammerMat.dispose();
    this.hud?.remove();
    delete (this.game as any).liveAuctionSnipe;
  }
}
