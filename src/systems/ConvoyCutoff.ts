/**
 * S888 Convoy Cutoff - block the road, take the crate.
 * ConvoyEscort has no public van/route API, only debug()
 * {active, checkpoint, vans}. So this polls that (throttled, `?.`)
 * and maps the checkpoint index onto the same grid route used by
 * ConvoyEscort (x = k*82 roads, right-hand lanes). No convoy cars
 * are spawned: the block is the player's own parked car, the
 * unload is a 2 s hold offer, and the payout is banked only
 * after driving away before the escort reacts.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';import { prop } from '../render/PropInst';

import { PAY } from './Bank';

const GATE = { x: -369, z: 33 };
const KIT = { x: -142, z: -110 }; // show-spot staging kit (Midtown park)
const BLOCK_R = 9;
const STOP_T = 9; // seconds the convoy is held once you plant your car
const ESCAPE_T = 12; // seconds to get clear before the escort reacts
const ESCAPE_D = 30;
const COOLDOWN = 20;
const POLL_T = 0.25;

const CHECKPOINTS: readonly (readonly [number, number])[] = [
  [-366.8, -82], [-164, -84.2], [-166.2, 41], [41, 38.8],
  [38.8, 246], [205, 243.8], [207.2, 82], [82, 84.2],
  [84.2, -164], [-82, -161.8], [-79.8, -369], [-369, -371.2],
];

type State = 'idle' | 'ready' | 'blocked' | 'getaway';
interface ConvoyDebug { active?: boolean; checkpoint?: number; vans?: number; }

export class ConvoyCutoff implements System {
  static anchor = { x: KIT.x, z: KIT.z, r: 90 };
  private game: Game;
  private kitGroup = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private coneA: InstHandle;
  private coneB: InstHandle;
  private crate: THREE.Mesh;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: KIT.x, z: KIT.z, color: '#ff5a3c', size: 10 };
  private state: State = 'idle';
  private target: [number, number] = [KIT.x, KIT.z];
  private blockedCp = -1;
  private checkpoint = -1;
  private kitHandles: InstHandle[] = [];
  private convoyLive = false;
  private stopLeft = 0;
  private escapeLeft = 0;
  private cooldown = 0;
  private pollT = 0;
  private disposed = false;

  constructor(game: Game) {
    this.game = game;
    (game as any).convoyCutoff = this;
    this.kitGroup.name = 'convoy-cutoff-kit';
    this.dynGroup.name = 'convoy-cutoff';
    this.dynGroup.visible = false;
    this.buildKit();
    game.gfx.scene.add(this.kitGroup);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: KIT.x, y: 0.06, z: KIT.z, scale: 5, color: 0xff5a3c, owner: this.dynGroup, visible: false });
    this.coneA = inst.add(prop('cone'), { x: KIT.x, y: 0, z: KIT.z, owner: this.dynGroup, visible: false });
    this.coneB = inst.add(prop('cone'), { x: KIT.x, y: 0, z: KIT.z, owner: this.dynGroup, visible: false });
    const crateGeo = new THREE.BoxGeometry(1.4, 1.1, 1.1);
    this.crate = new THREE.Mesh(crateGeo, mats.std({ color: 0xb9822e, roughness: 0.75 }));
    this.crate.castShadow = false;
    this.crate.visible = false;
    this.dynGroup.add(this.crate);
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffb27a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'blocked' || this.state === 'getaway'; }

  debug() {
    return {
      active: this.state !== 'idle',
      visible: this.kitGroup.visible || this.dynGroup.visible,
      state: this.state,
      convoyLive: this.convoyLive,
      checkpoint: this.checkpoint,
      target: [this.target[0], this.target[1]],
      stopLeft: this.state === 'blocked' ? Math.ceil(this.stopLeft) : 0,
      escapeLeft: this.state === 'getaway' ? Math.ceil(this.escapeLeft) : 0,
    };
  }

  private buildKit() {
    // Static staging kit at the show spot: stacked crates + a striped
    // barrier, one merged mesh, so the spot reads on camera even
    // between convoys. Never add/remove children after this.
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z);
      parts.push(g);
    };
    add(1.4, 1.1, 1.1, KIT.x - 4, 0.55, KIT.z + 4.2);
    add(1.4, 1.1, 1.1, KIT.x - 4, 1.65, KIT.z + 4.2);
    add(1.4, 1.1, 1.1, KIT.x - 2.4, 0.55, KIT.z + 4.2);
    add(3.2, 0.25, 0.5, KIT.x - 3.2, 1.0, KIT.z + 4.2, 0.35);
    add(0.4, 1.1, 0.4, KIT.x + 4.6, 0.55, KIT.z - 3.6);
    add(0.4, 1.1, 0.4, KIT.x + 4.6, 0.55, KIT.z + 1.8);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mats.std({ color: 0x9a7434, roughness: 0.8 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.kitGroup.add(mesh);
    // Two permanent cones at the kit (own handles, kit group owner).
    this.kitHandles.push(inst.add(prop('cone'), { x: KIT.x - 5.4, y: 0, z: KIT.z + 4.2, owner: this.kitGroup }));
    this.kitHandles.push(inst.add(prop('cone'), { x: KIT.x - 1.4, y: 0, z: KIT.z + 4.2, owner: this.kitGroup }));
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private pollConvoy() {
    const escort = this.game.feature<ConvoyEscortLike>('ConvoyEscort');
    const d = escort?.debug?.() as ConvoyDebug | undefined;
    const live = d?.active === true && typeof d.checkpoint === 'number' && d.checkpoint >= 0 && d.checkpoint < CHECKPOINTS.length;
    this.convoyLive = live;
    this.checkpoint = live ? d!.checkpoint! : -1;
    if (live && this.state !== 'blocked' && this.state !== 'getaway') this.target = [CHECKPOINTS[d!.checkpoint!][0], CHECKPOINTS[d!.checkpoint!][1]];
    return live;
  }

  private interact() {
    const i = (this.game as any).interact;
    return i && typeof i.offer === 'function' ? i : null;
  }

  private distTo(x: number, z: number, px: number, pz: number) {
    return Math.hypot(px - x, pz - z);
  }

  private startBlock() {
    const v = this.game.player.vehicle;
    if (!v) { this.game.hud.toast('NEED A CAR', 'Park your car across the road to block the convoy'); return; }
    if (Math.abs(v.speed) > 2.5) { this.game.hud.toast('TOO FAST', 'Stop first, then plant the block'); return; }
    this.state = 'blocked';
    this.blockedCp = this.checkpoint;
    this.stopLeft = STOP_T;
    this.dynGroup.visible = true;
    this.ring.set(this.target[0], 0.06, this.target[1], 5);
    this.ring.setVisible(true);
    this.coneA.set(this.target[0] - 3.4, 0, this.target[1] - 3.4, 1); this.coneA.setVisible(true);
    this.coneB.set(this.target[0] + 3.4, 0, this.target[1] + 3.4, 1); this.coneB.setVisible(true);
    this.crate.position.set(this.target[0], 0.55, this.target[1]);
    this.crate.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'convoy-cutoff', text: 'Convoy blocked - unload the crate' });
    this.game.hud.toast('CONVOY BLOCKED', 'Hold to unload the crate before they slip through');
  }

  private unload() {
    this.crate.visible = false;
    this.state = 'getaway';
    this.escapeLeft = ESCAPE_T;
    this.game.wanted.addHeat(100);
    this.game.bus.emit('crime', { kind: 'convoy-cutoff', heat: 0, position: this.game.player.position.clone() });
    this.game.hud.toast('CRATE TAKEN', 'Drive away before the escort reacts');
  }

  private endRun(ok: boolean, why: string) {
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'convoy-cutoff' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'convoy-cutoff' });
      this.game.hud.toast('CUT OFF', `+${PAY.gig} dollars - crate banked`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'convoy-cutoff' });
      this.game.hud.toast('BLOCK FAILED', why);
    }
    this.state = 'idle';
    this.cooldown = COOLDOWN;
    this.dynGroup.visible = false;
    this.ring.setVisible(false); this.coneA.setVisible(false); this.coneB.setVisible(false);
    this.crate.visible = false;
    this.setHud('');
  }

  update(dt: number) {
    if (this.disposed) return;
    const p = this.game.player?.position;
    if (!p || this.game.dead) { if (this.state === 'blocked' || this.state === 'getaway') this.endRun(false, 'Run over'); this.setHud(''); return; }
    if (this.cooldown > 0) this.cooldown -= dt;

    this.pollT -= dt;
    if (this.pollT <= 0) { this.pollT = POLL_T; this.pollConvoy(); }

    // Committed run: the checkpoint must not move on while blocked.
    if (this.state === 'blocked') {
      // The van still advances its checkpoint index on arrival (this
      // system simulates the stop), so only the job ending or the
      // stop window expiring fails the block.
      if (!this.convoyLive) { this.endRun(false, 'The escort run ended'); return; }
      this.stopLeft -= dt;
      if (this.stopLeft <= 0) { this.endRun(false, 'The convoy slipped through'); return; }
      this.setHud(`UNLOAD THE CRATE - ${Math.ceil(this.stopLeft)}s before they move`);
      this.blip.x = this.target[0]; this.blip.z = this.target[1];
      this.game.frameBlips.push(this.blip);
      const inter = this.interact();
      if (inter && this.distTo(this.target[0], this.target[1], p.x, p.z) < BLOCK_R) {
        inter.offer({
          id: 'convoy-cutoff-unload', x: this.target[0], y: 1, z: this.target[1], r: BLOCK_R, priority: 8,
          vehicleOk: true, hold: 2, label: `Hold to unload crate - ${PAY.gig} dollars`,
          act: () => this.unload(),
        });
      }
      return;
    }

    if (this.state === 'getaway') {
      this.escapeLeft -= dt;
      if (this.escapeLeft <= 0) { this.endRun(false, 'The escort caught you at the checkpoint'); return; }
      this.setHud(`GET AWAY - ${Math.ceil(this.escapeLeft)}s - drive clear of the checkpoint`);
      if (this.distTo(this.target[0], this.target[1], p.x, p.z) > ESCAPE_D) this.endRun(true, '');
      return;
    }

    // Idle / ready.
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - GATE.x, cam.z - GATE.z) > 600 && Math.hypot(cam.x - this.target[0], cam.z - this.target[1]) > 400;
    if (camFar && !this.convoyLive) return;

    if (this.convoyLive && this.cooldown <= 0) {
      this.state = 'ready';
      this.blip.x = this.target[0]; this.blip.z = this.target[1];
      this.game.frameBlips.push(this.blip);
      this.setHud(`CONVOY AT CHECKPOINT ${this.checkpoint + 1}/12 - block it`);
      const inter = this.interact();
      if (inter && this.distTo(this.target[0], this.target[1], p.x, p.z) < BLOCK_R) {
        if (this.game.player.vehicle) {
          inter.offer({
            id: 'convoy-cutoff-block', x: this.target[0], y: 1, z: this.target[1], r: BLOCK_R, priority: 7,
            vehicleOk: true, label: 'Plant your car across the road - block the convoy',
            act: () => this.startBlock(),
          });
        } else {
          inter.offer({
            id: 'convoy-cutoff-needcar', x: this.target[0], y: 1, z: this.target[1], r: BLOCK_R, priority: 5,
            label: 'Bring a car here to block the convoy',
            act: () => this.game.hud.toast('BRING A CAR', 'Park it across the road at the checkpoint'),
          });
        }
      }
    } else {
      this.state = 'idle';
      this.setHud('');
      // No convoy: say so at the escort gate, so the spot is never dead.
      if (this.distTo(GATE.x, GATE.z, p.x, p.z) < 12) {
        const inter = this.interact();
        if (inter) inter.offer({
          id: 'convoy-cutoff-wait', x: GATE.x, y: 1.2, z: GATE.z, r: 12, priority: 3,
          label: 'No convoy running - start an escort at the gate first',
          act: () => this.game.hud.toast('NO CONVOY', 'Start a convoy escort at the Rust Docks gate, then cut it off'),
        });
      }
    }
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.kitGroup);
    this.game.gfx.scene.remove(this.dynGroup);
    this.crate.geometry.dispose();
    this.ring.remove(); this.coneA.remove(); this.coneB.remove();
    for (const h of this.kitHandles) h.remove();
    this.hud?.remove();
    delete (this.game as any).convoyCutoff;
  }
}

// Local view of ConvoyEscort's public surface (it has no debug export).
type ConvoyEscortLike = { debug?: () => ConvoyDebug };
