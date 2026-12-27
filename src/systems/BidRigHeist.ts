/**
 * S3520 - Bid Rig Heist: a bidding lectern on the x = -70 pavement, east of
 * the x = -82 street. The gavel is the clock: a lot only falls while the gavel
 * is raised, so you bid on the lift, not on the bell. One interact offer
 * starts a 120 s auction; hold 1 s to bid only while the gavel is up for
 * PAY.petty each. A dropped-gavel bid costs 10 s. Six raised bids bank
 * PAY.job; a rival outbid raises heat via game.wanted. One walnut lectern,
 * one chalk lot board on a single unique emissive material, five folding
 * chairs, six PropKit props, one moving gavel, one ring.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';

const CX = -70, CZ = -215;
const NEAR = 300;
const DURATION = 120;
const NEED = 6;
const CYCLE = 4;            // gavel lift cycle, seconds
const RAISED_END = 2.6;     // gavel counts as raised until this point in the cycle
const RIVAL_EVERY = 20;

export class BidRigHeist implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring: ReturnType<typeof inst.add>;
  private boardMat = mats.unique({ color: 0x1d2b26, emissive: 0xffb347, emissiveIntensity: 0.4, roughness: 0.7 });
  private gavel = new THREE.Group();
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb347', size: 8 };
  private active = false;
  private bids = 0;
  private endsAt = 0;
  private nextAt = 0;
  private rivalAt = 0;
  private rivalOutbids = 0;
  private tick = 0;        // lot-board tick flash, 1 -> 0
  private disposed = false;

  constructor(private game: Game) {
    (game as any).bidRigHeist = this;
    this.group.name = 'bid-rig-heist';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffb347, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd9a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'bidrig', name: 'BID RIG', glyph: 'B', bg: '#5a1a12',
        rows: () => [
          { t: 'Bid Rig Lectern', s: this.active ? `${this.bids}/${NEED} bids - ${Math.max(0, Math.ceil(this.endsAt - this.game.time))}s left` : 'Bid only while the gavel is raised', c: '#ffb347' },
          { t: this.active ? 'Auction running' : 'Start the auction', s: this.active ? `${NEED} raised bids bank ${PAY.job} dollars` : `120 s - each raised bid ${PAY.petty} dollars`, act: () => this.start() },
        ],
      });
    }
  }

  busy() { return this.active; }

  private gavelPhase(): number { return ((this.game.time % CYCLE) + CYCLE) % CYCLE; }
  private gavelUp(): boolean { return this.gavelPhase() < RAISED_END; }

  private mesh(list: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
    const geo = mergeGeometries(list, false);
    list.forEach((g) => g.dispose());
    if (!geo) return null;
    this.myGeos.push(geo);
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = false; m.receiveShadow = true;
    m.matrixAutoUpdate = false; m.updateMatrix();
    return m;
  }

  private build() {
    const walnut: THREE.BufferGeometry[] = [];
    const brass: THREE.BufferGeometry[] = [];
    const box = (list: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, rz = 0) => {
      const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
      if (rz) g.rotateZ(rz);
      g.translate(x, y, z);
      list.push(g);
    };
    // Walnut lectern: foot, pedestal, sloped top, side rails.
    box(walnut, CX, 0.08, CZ, 1.7, 0.16, 1.3);
    box(walnut, CX, 0.55, CZ, 0.85, 0.9, 0.8);
    box(walnut, CX, 1.08, CZ, 1.9, 0.12, 1.45, -0.12);
    box(walnut, CX - 0.85, 1.18, CZ, 0.12, 0.3, 1.3);
    box(walnut, CX + 0.85, 1.02, CZ, 0.12, 0.3, 1.3);
    // Brass trim, board posts and chair frames.
    box(brass, CX, 1.02, CZ, 1.95, 0.05, 1.5);
    box(brass, CX - 0.55, 1.55, CZ, 0.07, 0.7, 0.07);
    box(brass, CX + 0.55, 1.55, CZ, 0.07, 0.7, 0.07);
    box(brass, CX, 0.35, CZ - 0.55, 1.4, 0.06, 0.06);
    box(brass, CX, 0.35, CZ + 0.55, 1.4, 0.06, 0.06);
    // Five folding chairs in an arc east of the lectern, facing the gavel.
    for (let i = 0; i < 5; i++) {
      const cz = CZ - 4 + i * 2;
      const cx = CX + 2.6;
      box(walnut, cx, 0.48, cz, 0.55, 0.06, 0.55);
      box(walnut, cx + 0.28, 0.85, cz, 0.06, 0.75, 0.55);
      for (const dx of [-0.22, 0.22]) for (const dz of [-0.22, 0.22]) box(brass, cx + dx, 0.24, cz + dz, 0.05, 0.48, 0.05);
    }
    const w = this.mesh(walnut, mats.std({ color: 0x6b4423, roughness: 0.65 }));
    if (w) this.group.add(w);
    const b = this.mesh(brass, mats.std({ color: 0xc9a227, roughness: 0.3, metalness: 0.9 }));
    if (b) this.group.add(b);
    // Chalk lot board on the one unique emissive material.
    const boardGeo = new THREE.PlaneGeometry(1.5, 0.85);
    this.myGeos.push(boardGeo);
    const board = new THREE.Mesh(boardGeo, this.boardMat);
    board.position.set(CX, 1.85, CZ);
    board.rotation.y = -Math.PI / 2;
    board.castShadow = false;
    this.group.add(board);
    // Brass gavel on a pivot at the lectern top: head at +x, lifts about z.
    const gParts: THREE.BufferGeometry[] = [];
    const handle = new THREE.CylinderGeometry(0.035, 0.035, 0.34, 10).toNonIndexed();
    handle.rotateZ(Math.PI / 2); handle.translate(0.17, 0, 0);
    gParts.push(handle);
    const head = new THREE.BoxGeometry(0.24, 0.12, 0.12).toNonIndexed();
    head.translate(0.4, 0, 0);
    gParts.push(head);
    const gGeo = mergeGeometries(gParts, false);
    gParts.forEach((g) => g.dispose());
    if (gGeo) {
      this.myGeos.push(gGeo);
      const gm = new THREE.Mesh(gGeo, mats.std({ color: 0xc9a227, roughness: 0.3, metalness: 0.9 }));
      gm.castShadow = false;
      this.gavel.add(gm);
    }
    this.gavel.position.set(CX - 0.35, 1.18, CZ);
    this.group.add(this.gavel);
    // Six PropKit props, all on the pavement east of the street.
    props.add(this.group, 'neon', { x: CX - 1, y: 3.4, z: CZ, rotY: -Math.PI / 2, text: 'BID', color: 0xffb347 });
    props.add(this.group, 'lamp', { x: CX - 1, z: CZ - 6, rotY: -Math.PI / 2, color: 0xffd9a0 });
    props.add(this.group, 'floodlight', { x: CX + 1.5, z: CZ + 5.5, rotY: Math.PI, scale: 0.7, color: 0xffb347 });
    props.add(this.group, 'stall', { x: CX + 2, z: CZ - 5.5, rotY: -Math.PI / 2, text: 'LOTS', color: 0xffb347 });
    props.add(this.group, 'sign', { x: CX - 0.5, z: CZ - 3, rotY: -Math.PI / 2, text: 'BID RIG', color: 0xb5651d });
    props.add(this.group, 'crates', { x: CX + 3, z: CZ + 4, rotY: 0.3, color: 0x9a6b3a });
  }

  private start() {
    if (this.disposed || this.active) return;
    if (this.game.time < this.nextAt) { this.game.hud.toast('LECTERN', 'The room resets in a moment'); return; }
    this.active = true;
    this.bids = 0; this.rivalOutbids = 0;
    this.endsAt = this.game.time + DURATION;
    this.rivalAt = this.game.time + RIVAL_EVERY;
    this.game.bus.emit('mission', { kind: 'start', id: 'bid-rig-heist', text: 'Six raised-gavel bids in 120 seconds' });
    this.game.hud.toast('AUCTION LIVE', `Bid only while the gavel is raised - 6 bids bank ${PAY.job} dollars`);
    this.playSound();
  }

  private bid() {
    if (!this.active) return;
    if (!this.gavelUp()) {
      this.endsAt -= 10;
      this.game.hud.toast('GAVEL DOWN', 'Bid on the lift - 10 s off the clock');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: this.pos() });
      return;
    }
    this.bids++;
    this.tick = 1;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'raised-gavel bid' });
    this.game.hud.toast(`BID ${this.bids}/${NEED}`, `+${PAY.petty} dollars - gavel was raised`);
    this.playSound();
    if (this.bids >= NEED) this.finish(true);
  }

  private finish(won: boolean) {
    if (!this.active) return;
    this.active = false;
    this.nextAt = this.game.time + 15;
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'bid rig auction banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'bid-rig-heist' });
      this.game.hud.toast('AUCTION BANKED', `Six raised bids - bonus +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bid-rig-heist' });
      this.game.hud.toast('HAMMER DOWN', `Only ${this.bids} of ${NEED} bids landed`);
    }
    this.playSound();
  }

  private pos(): THREE.Vector3 { return new THREE.Vector3(CX, 1, CZ); }
  private playSound() {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.pos() });
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    // Gavel: lift through the first second, hold raised, drop sharply.
    const ph = this.gavelPhase();
    const lift = ph < 1 ? ph : ph < 2.6 ? 1 : ph < 3 ? Math.max(0, 1 - (ph - 2.6) / 0.4) : 0;
    this.gavel.rotation.z = lift * 0.85;
    this.tick = Math.max(0, this.tick - dt * 2);
    const up = this.gavelUp();
    this.boardMat.emissiveIntensity = up ? 0.5 + this.tick * 1.4 : 0.15 + this.tick * 1.4;
    this.ring.setColor(this.active ? (up ? 0x3cdc5a : 0xff4444) : 0xffb347);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const dist2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;

    if (!this.active) {
      this.setHud(dist2 < 100 ? `BID RIG - bid only while the gavel is raised, 6 bids bank ${PAY.job} dollars` : '');
      if (onFoot && this.game.time >= this.nextAt && dist2 < 49) {
        (this.game as any).interact?.offer({
          id: 'bid-rig-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: `Start auction - 120 s, 6 raised bids bank ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    if (this.game.time >= this.endsAt) { this.finish(false); return; }
    if (this.game.time >= this.rivalAt) {
      this.rivalAt = this.game.time + RIVAL_EVERY;
      this.rivalOutbids++;
      this.game.wanted.addHeat(25);
      this.game.bus.emit('toast', { big: 'RIVAL OUTBIDS YOU', small: 'Heat rising - keep bidding on the lift' });
      this.playSound();
    }
    this.game.frameBlips.push(this.blip);
    const left = Math.ceil(this.endsAt - this.game.time);
    this.setHud(`AUCTION ${left}s - bid ${this.bids}/${NEED} - gavel ${up ? 'RAISED - bid now' : 'down - wait'}`);
    if (onFoot && dist2 < 16) {
      (this.game as any).interact?.offer({
        id: 'bid-rig-bid', x: CX, y: 1, z: CZ, r: 4, priority: 5, hold: 1,
        label: `Bid ${this.bids + 1}/${NEED} - hold, +${PAY.petty} dollars${up ? ' - GAVEL RAISED' : ' - GAVEL DOWN'}`,
        act: () => this.bid(),
      });
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      bids: this.bids, need: NEED, gavelUp: this.gavelUp(),
      left: this.active ? Math.max(0, Math.ceil(this.endsAt - this.game.time)) : 0,
      rivalOutbids: this.rivalOutbids,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.hud = null;
    this.ring.remove();
    this.boardMat.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    delete (this.game as any).bidRigHeist;
  }
}
