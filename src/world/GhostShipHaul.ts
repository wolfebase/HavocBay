/**
 * S641 - Ghost Ship Haul. 22:00-04:00 the ghost ship drifts to the cove at
 * (177, 596) and leaves 3 unclaimed crates on her deck. Board the haul from
 * the shore, hoist each crate (hold 2 s) and carry it back to the cove ring
 * (hold 2 s) within 3 minutes for PAY.gig. A lantern-wisp haunts the deck
 * and scares the player back 5 m once per crate. Builds on game.ghostShip
 * (position only, never rebuilds the ship). One inst box batch, one ped.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';

const COVE = { x: 177, z: 596 };
const DECK_FALLBACK = { x: 176.5, z: 650 }; // where she ends (GhostShip.ts, B); ship drifted in before her 01:00 sail
const HAUL_SECS = 240, HOLD_SECS = 2, CRATES = 3, NEAR = 600;
const DECK_OFF = [[-4, 0], [0, 0], [4, 0]] as const;
const SHORE_OFF = [[-2.4, -2], [0, -2], [2.4, -2]] as const;

export class GhostShipHaul implements System {
  static anchor = { x: COVE.x, z: COVE.z, r: 90 };
  private group = new THREE.Group();
  private crates: InstBatch | null = null;
  private ring: InstHandle;
  private beam: InstHandle;
  private orb: InstHandle;
  private wisp: CharacterModel;
  private blip: Blip = { x: COVE.x, z: COVE.z, color: '#b18cff', size: 7 };
  private hud: HTMLDivElement;
  private lastHud = '';
  private disposed = false;
  private inWindow = false;
  private haul = false;
  private left = 0;
  private done = 0;
  private carried = -1; // crate index on the player's back, -1 = none
  private scaredFor = -1; // crate cycle already scared by the wisp
  private crateX = new Float32Array(CRATES);
  private crateZ = new Float32Array(CRATES);
  private crateY = new Float32Array(CRATES);
  private crateState = new Uint8Array(CRATES); // 0 deck, 1 carried, 2 ashore
  private dummy = new THREE.Object3D();
  private crateColors = [new THREE.Color(0xc89850), new THREE.Color(0x3ec8ff), new THREE.Color(0x3cdc5a)];
  private wispA = 0;

  constructor(private game: Game) {
    (game as any).ghostShipHaul = this;
    this.group.name = 'ghost-ship-haul';
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
    this.crates = inst.batch('box', CRATES, { owner: this.group, color: 0x8a6a40 });
    this.crates.visible = false;
    this.ring = inst.add('ring', { x: COVE.x, y: 0.06, z: COVE.z, scale: 3.2, color: 0xb18cff, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: DECK_FALLBACK.x, y: 0, z: DECK_FALLBACK.z, sx: 1.4, sy: 22, sz: 1.4, color: 0x9fd8ff, owner: this.group, visible: false });
    this.orb = inst.add('orb', { x: DECK_FALLBACK.x, y: 3, z: DECK_FALLBACK.z, scale: 0.55, color: 0xffd98a, owner: this.group, visible: false });
    this.wisp = new CharacterModel(MODELS.woman);
    this.wisp.applyLook(randomLook('beach', true, () => 0.37));
    this.wisp.object.name = 'ghost-ship-wisp';
    this.wisp.object.visible = false;
    this.wisp.whenReady.then(() => { if (!this.disposed) this.wisp.play('idle', 0); }).catch(() => {});
    this.group.add(this.wisp.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#d8c8ff;text-shadow:0 2px 4px #000,0 0 8px #6a4fd8;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.setHud('');
  }

  busy(): boolean { return this.haul; }

  debug() {
    return { active: this.haul || this.inWindow, visible: this.group.visible, inWindow: this.inWindow,
      haul: this.haul, crates: this.done, timeLeft: +this.left.toFixed(1),
      tod: +this.game.gfx.timeOfDay.toFixed(2), x: COVE.x, z: COVE.z };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private inHours(h: number) { return h >= 22 || h < 4; }

  /** Live ship position when she is sailing (01:00+), else the drifted-in fallback. */
  private deckPos(): { x: number; z: number } {
    const gs = (this.game as any).ghostShip;
    const h = this.game.gfx.timeOfDay;
    if (gs?.position && h >= 1) return { x: gs.position.x, z: gs.position.z };
    return DECK_FALLBACK;
  }

  private startHaul() {
    const d = this.deckPos();
    for (let i = 0; i < CRATES; i++) {
      this.crateX[i] = d.x + DECK_OFF[i][0]; this.crateZ[i] = d.z + DECK_OFF[i][1];
      this.crateY[i] = 2.8; this.crateState[i] = 0;
    }
    this.haul = true; this.left = HAUL_SECS; this.done = 0; this.carried = -1; this.scaredFor = -1;
    this.crates!.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'ghost-ship-haul', text: 'Haul 3 ghost crates ashore' });
    this.game.bus.emit('toast', { big: 'GHOST SHIP HAUL', small: 'Hoist the crates and carry them to the cove ring' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private endHaul(ok: boolean) {
    this.haul = false; this.carried = -1; this.scaredFor = -1;
    if (this.crates) this.crates.visible = false;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'ghost ship haul' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'ghost-ship-haul' });
      this.game.bus.emit('toast', { big: 'CARGO CLAIMED', small: `+${PAY.gig} dollars - nobody else wanted it` });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ghost-ship-haul' });
      this.game.bus.emit('toast', { big: 'THE TIDE TOOK THEM', small: 'Too slow - the crates are gone with the ship' });
    }
  }

  private updateCrates(dt: number) {
    const p = this.game.player.position;
    for (let i = 0; i < CRATES; i++) {
      if (this.crateState[i] === 1) { this.crateX[i] = p.x; this.crateZ[i] = p.z; this.crateY[i] = p.y + 1.1; }
      this.dummy.position.set(this.crateX[i], this.crateY[i] + Math.sin(this.game.time * 2 + i * 2) * 0.05, this.crateZ[i]);
      this.dummy.rotation.set(0, i * 0.7, 0);
      this.dummy.scale.setScalar(1.15);
      this.dummy.updateMatrix();
      this.crates!.setMatrixAt(i, this.dummy.matrix);
      this.crates!.setColorAt(i, this.crateColors[this.crateState[i]]);
    }
  }

  private updateWisp(dt: number) {
    const d = this.deckPos();
    this.wispA += dt * 0.45;
    const wx = d.x + Math.sin(this.wispA) * 7, wz = d.z + Math.cos(this.wispA * 0.8) * 7;
    this.wisp.object.position.set(wx, 0.6 + Math.sin(this.game.time * 1.4) * 0.35, wz);
    this.wisp.object.rotation.y = Math.atan2(COVE.x - wx, COVE.z - wz);
    this.orb.set(wx, 2.5, wz, 0.55 + Math.sin(this.game.time * 3) * 0.08);
    if (this.wisp.mixer) this.wisp.update?.(dt);
    // Scare: once per crate cycle, shove the player 5 m away from the wisp.
    const p = this.game.player.position;
    const dx = p.x - wx, dz = p.z - wz, dist = Math.hypot(dx, dz);
    const cycle = this.carried >= 0 ? this.carried : this.done;
    if (dist < 4.5 && dist > 0.01 && this.scaredFor !== cycle && !this.game.player.vehicle) {
      this.scaredFor = cycle;
      p.x = wx + (dx / dist) * 5; p.z = wz + (dz / dist) * 5;
      this.game.shake += 0.12;
      this.game.bus.emit('toast', { big: 'THE WISP!', small: 'A lantern-wisp scares you back from the deck' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: p.clone() });
    }
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const g = this.game, cam = g.gfx.camera.position, p = g.player.position;
    const camD2 = (cam.x - COVE.x) ** 2 + (cam.z - COVE.z) ** 2;
    this.inWindow = this.inHours(g.gfx.timeOfDay);
    if (this.haul && !this.inWindow) this.endHaul(false);
    if (camD2 > NEAR * NEAR) {
      this.group.visible = false;
      if (this.haul) this.setHud('');
      return;
    }
    this.group.visible = this.inWindow;
    this.wisp.object.visible = this.haul;
    this.orb.setVisible(this.haul);
    this.ring.setVisible(this.inWindow);
    this.beam.setVisible(this.inWindow);
    if (!this.inWindow) { this.setHud(''); return; }
    this.game.frameBlips.push(this.blip);
    const d = this.deckPos();
    this.beam.set(d.x, 0, d.z, 1.4);
    const onFoot = !g.player.vehicle && !g.dead;
    // Board offer at the cove when idle.
    if (!this.haul && onFoot && (p.x - COVE.x) ** 2 + (p.z - COVE.z) ** 2 < 49) {
      (g as any).interact?.offer({
        id: 'ghost-ship-haul-board', x: COVE.x, y: 1, z: COVE.z, r: 7, priority: 4,
        label: `Haul the ghost ship cargo - ${PAY.gig} dollars in 3 minutes`,
        act: () => this.startHaul(),
      });
    }
    if (!this.haul) {
      const deckD = Math.hypot(p.x - d.x, p.z - d.z);
      this.setHud(deckD < 40 ? 'The ghost ship drifts off the cove - crates on her deck' : 'Ghost ship cargo at the cove - board from the shore');
      return;
    }
    // Haul running.
    this.left -= dt;
    if (this.left <= 0) { this.endHaul(false); return; }
    const mins = Math.floor(this.left / 60), secs = Math.floor(this.left % 60);
    this.setHud(`GHOST HAUL ${this.done}/${CRATES} crates - ${mins}:${String(secs).padStart(2, '0')} left${this.carried >= 0 ? ' - carry it to the cove ring' : ''}`);
    this.updateCrates(dt);
    this.updateWisp(dt);
    if (this.carried < 0) {
      // Hoist the nearest deck crate.
      let best = -1, bd = 36;
      for (let i = 0; i < CRATES; i++) if (this.crateState[i] === 0) {
        const dd = (p.x - this.crateX[i]) ** 2 + (p.z - this.crateZ[i]) ** 2;
        if (dd < bd) { bd = dd; best = i; }
      }
      if (best >= 0 && onFoot) {
        const idx = best;
        (g as any).interact?.offer({
          id: 'ghost-ship-haul-hoist', x: this.crateX[idx], y: 2, z: this.crateZ[idx], r: 6, priority: 5,
          hold: HOLD_SECS, label: 'Hoist the ghost crate onto your back',
          act: () => { if (this.haul && this.crateState[idx] === 0) { this.crateState[idx] = 1; this.carried = idx; this.scaredFor = -1; } },
        });
      }
    } else if (onFoot && (p.x - COVE.x) ** 2 + (p.z - COVE.z) ** 2 < 49) {
      const idx = this.carried;
      (g as any).interact?.offer({
        id: 'ghost-ship-haul-drop', x: COVE.x, y: 1, z: COVE.z, r: 7, priority: 5,
        hold: HOLD_SECS, label: 'Set the crate down at the cove',
        act: () => {
          if (!this.haul || this.carried !== idx || this.crateState[idx] !== 1) return;
          this.crateState[idx] = 2; this.carried = -1; this.done++;
          this.crateX[idx] = COVE.x + SHORE_OFF[idx][0]; this.crateZ[idx] = COVE.z + SHORE_OFF[idx][1]; this.crateY[idx] = 0.6;
          this.scaredFor = -1;
          this.game.bus.emit('toast', { big: 'CRATE ASHORE', small: `${this.done} of ${CRATES} saved from the ghost ship` });
          if (this.done >= CRATES) this.endHaul(true);
        },
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.haul = false;
    this.crates?.dispose();
    this.ring.remove(); this.beam.remove(); this.orb.remove();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).ghostShipHaul;
  }
}
