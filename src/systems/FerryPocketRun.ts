import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const PIER_X = 262, PIER_Z = 600, DECK_X = 302, DECK_Z = 664; // starts beside the carnival deck and sails straight out
const RUN_S = 240, GOAL = 4, SWEEP_S = 20, LIFT_R = 3.5, SPOT_R = 3, DECK_Y = 1.4;
const SPOTS: [number, number][] = [[-2.2, -7], [2.2, -3], [-2.2, 1], [2.2, 6]];

interface Passenger {
  model: CharacterModel;
  lx: number; lz: number; phase: number; lifted: boolean; spotCd: number;
}

export class FerryPocketRun implements System {
  static anchor = { x: 262, z: 600, r: 90 };

  private group = new THREE.Group();
  private deck = new THREE.Group();
  private ring: InstHandle;
  private pierRing: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: PIER_X, z: PIER_Z, color: '#ffd23f', size: 8 };
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private deckX = DECK_X;
  private deckZ = DECK_Z;
  private prevDeckX = DECK_X;
  private prevDeckZ = DECK_Z;
  private passengers: Passenger[] = [];
  private guard: CharacterModel | null = null;
  private guardLx = 0; private guardLz = 0;
  private pollT = 0;
  private fleetSeen = false;
  private visible = false;

  constructor(private game: Game) {
    (game as any).ferryPocketRun = this;
    this.group.name = 'ferry-pocket-run';
    this.game.gfx.scene.add(this.group);
    this.buildDeck();
    this.group.add(this.deck);
    this.deck.visible = false;
    this.pierRing = inst.add('ring', { x: PIER_X, y: 0.06, z: PIER_Z, scale: 3.5, color: 0xffd23f, owner: this.group });
    this.ring = inst.add('ring', { x: PIER_X, y: DECK_Y + 0.05, z: PIER_Z, scale: 1.6, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRun(false, 'Run over - you went down'); });
  }

  debug() {
    return {
      active: this.active, visible: this.visible,
      wallets: this.idx, goal: GOAL, timeLeft: Math.round(this.timeLeft),
      deck: { x: Math.round(this.deckX), z: Math.round(this.deckZ) },
      fleet: this.fleetSeen, guardSweeping: this.sweeping(),
    };
  }

  busy() { return this.active; }

  private sweeping() { return this.active && (this.elapsed % SWEEP_S) < SWEEP_S - 4; }

  private inHours() {
    const h = this.game.gfx.timeOfDay;
    return h >= 12 && h < 20;
  }

  private buildDeck() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const c = new THREE.Color(hex);
      const g = new THREE.BoxGeometry(w, h, d).translate(x, y, z);
      const n = g.attributes.position.count;
      const a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      parts.push(g);
    };
    box(8.4, 1.1, 22, 0, 0.55, 0, 0x2a6f7a);
    box(7.6, 0.22, 21, 0, DECK_Y - 0.11, 0, 0x8a8f94);
    box(6.4, 2.6, 5, 0, DECK_Y + 1.3, -7.5, 0xe8ecf0);
    box(6.6, 0.3, 5.2, 0, DECK_Y + 2.75, -7.5, 0x1a7a8a);
    box(5.2, 1.0, 3.2, 0, DECK_Y + 0.5, 8.2, 0xb4bcc2);
    for (const s of [-1, 1]) {
      for (let i = 0; i < 5; i++) box(0.14, 1.0, 0.14, s * 3.7, DECK_Y + 0.5, -9 + i * 4.5, 0x3a3c40);
      box(0.14, 0.14, 20.5, s * 3.7, DECK_Y + 1.0, 0, 0xd8262c);
    }
    for (const z of [-6, 0, 6]) {
      box(0.22, 3.2, 0.22, -3.2, DECK_Y + 1.6, z, 0x3a3c40);
      box(0.5, 0.5, 0.5, -3.2, DECK_Y + 3.3, z, 0xffd45a);
    }
    box(1.4, 0.9, 1.4, 2.6, DECK_Y + 0.45, 4.5, 0x8a5a3a);
    box(1.0, 0.7, 1.0, -2.6, DECK_Y + 0.35, -1.5, 0x5a6a72);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.deck.add(mesh);
  }

  private spawnPed(lx: number, lz: number, female: boolean, police: boolean): CharacterModel {
    const m = new CharacterModel(female ? MODELS['woman'] : MODELS['man']);
    m.applyLook(police ? randomLook('police', female, () => 0.6) : randomLook('casual', female, () => 0.2 + lx * 0.05 + lz * 0.03));
    m.object.position.set(DECK_X + lx, DECK_Y, DECK_Z + lz);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    return m;
  }

  private startRun() {
    if (this.active || this.game.player.vehicle || this.game.dead) return;
    this.active = true;
    this.idx = 0;
    this.timeLeft = RUN_S;
    this.elapsed = 0;
    this.deckX = DECK_X; this.deckZ = DECK_Z;
    this.prevDeckX = DECK_X; this.prevDeckZ = DECK_Z;
    this.passengers = [];
    for (let i = 0; i < GOAL; i++) {
      const [lx, lz] = SPOTS[i];
      this.passengers.push({
        model: this.spawnPed(lx, lz, i % 2 === 1, false),
        lx, lz, phase: i * 1.7, lifted: false, spotCd: 0,
      });
    }
    this.guard = this.spawnPed(0, -8, false, true);
    this.deck.visible = true;
    this.ring.setVisible(true);
    this.game.player.teleport(new THREE.Vector3(DECK_X, DECK_Y, DECK_Z + 9.5));
    this.game.bus.emit('mission', { kind: 'start', id: 'ferry-pocket-run', text: 'Lift 4 wallets on the crossing' });
    this.game.hud.toast('FERRY POCKET RUN', 'Lift 4 wallets in order - guard sweeps every 20 s');
  }

  private endRun(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    for (const p of this.passengers) this.group.remove(p.model.object);
    this.passengers = [];
    if (this.guard) { this.group.remove(this.guard.object); this.guard = null; }
    this.deck.visible = false;
    this.ring.setVisible(false);
    this.setHud('');
    this.game.player.teleport(new THREE.Vector3(PIER_X, 2.2, PIER_Z));
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'ferry pocket run' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'ferry-pocket-run' });
      this.game.hud.toast('CROSSING CLEARED', `+${PAY.gig} dollars gig payout`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ferry-pocket-run' });
      this.game.hud.toast('RUN BLOWN', why);
    }
  }

  private lift(i: number) {
    const p = this.passengers[i];
    if (!p || p.lifted || !this.active) return;
    p.lifted = true;
    this.idx++;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'ferry pocket lift' });
    if (this.sweeping()) {
      this.timeLeft -= 10;
      this.game.hud.toast('CAUGHT IN THE SWEEP', '-10 seconds');
    }
    this.game.hud.toast('WALLET LIFTED', `+${pay} dollars${wanted ? ' (wanted bonus)' : ''} - ${this.idx}/${GOAL}`);
    this.group.remove(p.model.object);
    if (this.idx >= GOAL) this.endRun(true, '');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - PIER_X, cam.z - PIER_Z) > 350;
    this.pollT -= dt;
    if (this.pollT <= 0) {
      this.pollT = 0.25;
      try { this.fleetSeen = !!this.game.feature('FerryFleet'); } catch { this.fleetSeen = false; }
    }
    this.visible = this.active || (!camFar && this.inHours());
    this.pierRing.setVisible(!this.active && !camFar && this.inHours());
    if (!this.active) {
      if (camFar) return;
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && this.inHours()
        && (p.x - PIER_X) ** 2 + (p.z - PIER_Z) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'ferry-pocket-board', x: PIER_X, y: 1, z: PIER_Z, r: 7, priority: 4,
          label: `Board the ferry - Pocket Run, ${GOAL} wallets, ${PAY.gig} dollars gig`,
          act: () => this.startRun(),
        });
      } else if (!camFar) {
        this.setHud(this.inHours() ? '' : 'Ferry Pocket Run - 12:00 to 20:00 at the pier');
      }
      return;
    }
    // active: deck moves, player rides along keeping their local offset
    this.elapsed += dt;
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRun(false, 'Out of time - the crossing ended'); return; }
    const p = this.game.player.position;
    this.prevDeckX = this.deckX; this.prevDeckZ = this.deckZ;
    this.deckZ += dt * 1.9;
    this.deck.position.set(this.deckX, 0, this.deckZ);
    if (!this.game.player.vehicle) {
      // ride the deck: shift the physics body by the deck delta, keep velocity (walking) and pin y
      const t = this.game.player.body.translation();
      this.game.player.body.setTranslation({
        x: t.x + (this.deckX - this.prevDeckX),
        y: DECK_Y + 0.94,
        z: t.z + (this.deckZ - this.prevDeckZ),
      }, true);
      p.x = this.deckX + (t.x - this.prevDeckX); p.z = this.deckZ + (t.z - this.prevDeckZ); p.y = DECK_Y;
    }
    // passengers + guard ride the deck
    for (const pass of this.passengers) {
      if (pass.lifted) continue;
      pass.spotCd = Math.max(0, pass.spotCd - dt);
      const wx = pass.lx + Math.sin(this.elapsed * 0.4 + pass.phase) * 0.35;
      const wz = pass.lz + Math.cos(this.elapsed * 0.3 + pass.phase) * 0.3;
      pass.model.object.position.set(this.deckX + wx, DECK_Y, this.deckZ + wz);
      pass.model.update(dt);
      // out-of-order approach: a passenger spots you
      if (pass !== this.passengers[this.idx] && pass.spotCd <= 0
        && Math.hypot(p.x - pass.model.object.position.x, p.z - pass.model.object.position.z) < SPOT_R) {
        pass.spotCd = 6;
        this.timeLeft -= 10;
        this.game.hud.toast('SPOTTED!', 'A passenger saw you - work in order, -10 seconds');
      }
    }
    if (this.guard) {
      const phase = (this.elapsed % SWEEP_S) / SWEEP_S;
      this.guardLz = -8.5 + phase * 17;
      this.guardLx = 2.4 * Math.sin(phase * Math.PI * 2);
      this.guard.object.position.set(this.deckX + this.guardLx, DECK_Y, this.deckZ + this.guardLz);
      this.guard.object.rotation.y = Math.cos(phase * Math.PI * 2) > 0 ? 0.6 : -0.6;
      this.guard.update(dt);
    }
    // blip + ring on the current target only
    const cur = this.passengers[this.idx];
    if (cur && !cur.lifted) {
      this.blip.x = cur.model.object.position.x;
      this.blip.z = cur.model.object.position.z;
      this.game.frameBlips.push(this.blip);
      this.ring.set(cur.model.object.position.x, DECK_Y + 0.05, cur.model.object.position.z, 1.6);
      if (Math.hypot(p.x - cur.model.object.position.x, p.z - cur.model.object.position.z) < LIFT_R) {
        const wanted = this.game.wanted.level > 0;
        (this.game as any).interact?.offer({
          id: 'ferry-pocket-lift', x: cur.model.object.position.x, y: DECK_Y + 1, z: cur.model.object.position.z,
          r: LIFT_R, priority: 6, hold: 1,
          label: `Hold to lift wallet ${this.idx + 1}/${GOAL} - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
          act: () => this.lift(this.idx),
        });
      }
    }
    const wanted = this.game.wanted.level > 0;
    this.setHud(`POCKET RUN ${this.idx}/${GOAL} - ${Math.ceil(this.timeLeft)}s left${this.sweeping() ? ' - GUARD SWEEPING' : ''}${wanted ? ' - wanted +25%' : ''}`);
  }

  dispose() {
    this.disposed = true;
    for (const p of this.passengers) this.group.remove(p.model.object);
    this.passengers = [];
    if (this.guard) { this.group.remove(this.guard.object); this.guard = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ring.remove();
    this.pierRing.remove();
    this.hud?.remove();
    delete (this.game as any).ferryPocketRun;
  }
}
