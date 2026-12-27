import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { Getaway } from './Getaway';

const CX = 246, CZ = 328;
const QX = 260; // 14 m east of the x = 246 road centre, on the sidewalk
const FRONT_Z = 292; // front of the queue, facing the stall at z = 288
const SLOT = 1.6;
const NEAR = 300;
const RUN_S = 240;
const N_PEDS = 8;
const N_STUBS = 5;
const ADVANCE_S = 6;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Queuer { model: CharacterModel; x: number; z: number; slot: number; hasStub: boolean; stolen: boolean; }

export class TicketStubHeist implements System {
  static anchor = { x: 246, z: 328, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: QX, z: FRONT_Z, color: '#ffd23f', size: 9 };
  private stubs!: InstBatch;
  private ring!: ReturnType<typeof inst.add>;
  private peds: Queuer[] = [];
  private running = false;
  private starting = false;
  private timeLeft = 0;
  private stolen = 0;
  private advanceT = ADVANCE_S;
  private checkAcc = 0;
  private pushCd = 0;
  private lastRingKey = '';
  private lastTarget = -1;

  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[272, 422, 'the ticket tout'], [232, 288, 'the back entrance']], 120, 'ticket stubs');
    (game as any).ticketStubHeist = this;
    this.group.name = 'ticket-stub-heist';
    game.gfx.scene.add(this.group);
    this.build();
    this.makePeds();
    this.stubs = inst.batch('box', N_STUBS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.36, 0.09, 0.24), color: 0xffd23f });
    this.refreshStubs();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'ticket-stubs', name: 'TICKETS', glyph: 'T', bg: '#7a4fd8',
      rows: () => [
        { t: 'Ticket Stub Heist', s: this.running ? `Stolen ${this.stolen}/5 - ${Math.ceil(this.timeLeft)}s left` : 'Open 18:00-23:00 at 260, 288', c: '#ffd23f' },
        { t: 'Work the queue', s: `Steal behind a holder - ${PAY.job} dollars each`, act: () => { void this.startHeist(); } },
      ],
    });
  }

  private build() {
    props.add(this.group, 'stall', { x: QX, z: 288, text: 'TICKETS', color: 0xffd23f });
    props.add(this.group, 'tent', { x: 257, z: 316.5, rotY: -0.35, color: 0x7a4fd8 });
    props.add(this.group, 'neon', { x: QX, y: 4.2, z: 288, text: 'TICKETS', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: QX, z: 302 });
    props.add(this.group, 'lamp', { x: QX, z: 344 });
    props.add(this.group, 'crates', { x: 257.2, z: 290, rotY: 0.3, color: 0x7a4fd8 });
    props.add(this.group, 'barrels', { x: 267, z: 338, color: 0x7a4fd8 });
    props.add(this.group, 'cart', { x: 257, z: 308, rotY: -0.2, color: 0xffd23f });
    this.ring = inst.add('ring', { x: QX, y: 0.06, z: FRONT_Z + SLOT, scale: 1.1, color: 0xffd23f, owner: this.group });
    this.ring.setVisible(false);
  }

  private makePeds() {
    for (let i = 0; i < N_PEDS; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.11));
      const z = FRONT_Z + i * SLOT;
      m.object.position.set(QX, 0, z);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push({ model: m, x: QX, z, slot: i, hasStub: i < N_STUBS, stolen: false });
    }
  }

  private openNow(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 && h < 23; }
  start() { if (!this.running && !this.starting) void this.startHeist(); }
  busy() { return this.running; }

  private async startHeist() {
    if (this.running || this.starting || this.disposed) return;
    this.starting = true;
    const dlg = (this.game as any).dialogue as { play(lines: unknown[]): Promise<string | null> } | undefined;
    if (dlg && typeof dlg.play === 'function') {
      try {
        const pick = await dlg.play([
          { who: 'TICKET SELLER', text: 'Five stubs go out tonight, and the queue moves slow. Stay behind the holder and nobody notices.' },
          { who: 'player', text: 'What is in it for me?', choice: [{ label: 'Take the heist', value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
        ]);
        if (this.disposed || pick === 'no') { this.starting = false; return; }
      } catch { /* start without dialogue */ }
    }
    this.starting = false;
    this.running = true;
    this.timeLeft = RUN_S; this.stolen = 0; this.advanceT = ADVANCE_S; this.pushCd = 0; this.lastRingKey = '';
    for (let i = 0; i < this.peds.length; i++) { this.peds[i].slot = i; this.peds[i].hasStub = i < N_STUBS; this.peds[i].stolen = false; }
    this.refreshStubs();
    this.game.bus.emit('mission', { kind: 'start', id: 'ticket-stub-heist', text: 'Steal 5 ticket stubs from the queue' });
    this.game.hud.toast('TICKET STUB HEIST', `Stand directly behind a holder - ${PAY.job} dollars each, all 5 banks ${PAY.heist}`);
    try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
  }

  stop(pass: boolean) {
    if (!this.running) return;
    this.running = false;
    this.getaway.stop();
    this.ring.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'ticket-stub-heist' });
  }

  /** Next holder in queue order (smallest slot, stub intact). -1 when none. */
  private targetIdx(): number {
    let best = -1, bestSlot = 999;
    for (let i = 0; i < this.peds.length; i++) {
      const p = this.peds[i];
      if (p.hasStub && !p.stolen && p.slot < bestSlot) { bestSlot = p.slot; best = i; }
    }
    return best;
  }

  private slotZ(slot: number) { return FRONT_Z + slot * SLOT; }

  /** Front ped wraps to the back; everyone else steps one slot forward. Stubs stay with their holder. */
  private advanceQueue() {
    if (this.peds.length === 0) return;
    let front = 0;
    for (let i = 1; i < this.peds.length; i++) if (this.peds[i].slot < this.peds[front].slot) front = i;
    for (const p of this.peds) p.slot = p === this.peds[front] ? N_PEDS - 1 : p.slot - 1;
  }

  private steal(idx: number) {
    const p = this.peds[idx];
    if (!this.running || !p || !p.hasStub || p.stolen) return;
    p.stolen = true; this.stolen++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'ticket stub steal' });
    this.game.hud.toast(`STUB ${this.stolen}/5 STOLEN`, `+${PAY.job} dollars - clean, no heat`);
    try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6 }); } catch { /* no audio */ }
    this.refreshStubs();
    this.advanceQueue();
    if (this.stolen >= N_STUBS) {
      this.ring.setVisible(false); this.setHud('');
      this.getaway.start(() => {
        this.game.bus.emit('cash', { amount: PAY.heist, reason: 'ticket stub heist' });
        this.game.hud.toast('HEIST BANKED', `All 5 stubs - bonus +${PAY.heist} dollars`);
        this.stop(true);
      }, () => this.stop(false));
      return;
    }
    this.lastRingKey = '';
  }

  private push(idx: number) {
    if (!this.running || this.pushCd > 0) return;
    this.pushCd = 2;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted?.addHeat?.(15); } catch { /* wanted optional */ }
    this.game.bus.emit('crime', { kind: 'ticket-queue-push', heat: 15, position: this.game.player.position });
    this.game.hud.toast('PUSHED AHEAD', '-10 seconds, +15 heat - the queue shuffles, you gain nothing');
    this.advanceQueue();
    this.lastRingKey = '';
    if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', `${this.stolen} of 5 stubs stolen`); this.stop(false); }
  }

  private refreshStubs() {
    let n = 0;
    for (const p of this.peds) {
      if (!p.hasStub || p.stolen) continue;
      if (n < N_STUBS) {
        _m.makeTranslation(p.x, 1.55, p.z);
        this.stubs.setMatrixAt(n, _m);
        this.stubs.setColorAt(n, _c.setHex(0xffd23f));
        this.stubs.handles[n].setVisible(true);
      }
      n++;
    }
    this.stubs.count = Math.min(n, N_STUBS);
  }

  private offer() {
    const p = this.game.player.position;
    if (this.game.dead || this.game.player.vehicle) return;
    const near = (x: number, z: number, r: number) => (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
    if (this.running) {
      const ti = this.targetIdx();
      if (ti < 0) return;
      const holder = this.peds[ti];
      const behindZ = this.slotZ(holder.slot) + SLOT;
      const behind = Math.abs(p.x - QX) < 1.0 && Math.abs(p.z - behindZ) < 1.2;
      if (behind) {
        (this.game as any).interact?.offer({
          id: 'ticket-stub-steal', x: QX, y: 1, z: behindZ, r: 1.6, priority: 6,
          label: `Lift the stub - ${PAY.job} dollars`,
          act: () => this.steal(ti),
        });
      } else if (this.pushCd <= 0 && Math.abs(p.x - QX) < 1.6 && Math.abs(p.z - holder.z) < 2.3) {
        (this.game as any).interact?.offer({
          id: 'ticket-stub-push', x: QX, y: 1, z: holder.z, r: 2.4, priority: 4,
          label: 'Push ahead -10s, +15 heat',
          act: () => this.push(ti),
        });
      }
      return;
    }
    if (!near(QX, 288, 10)) return;
    if (!this.openNow()) {
      this.setHud('TICKETS  18:00-23:00');
      (this.game as any).interact?.offer({
        id: 'ticket-stub-closed', x: QX, y: 1, z: 288, r: 9, priority: 3,
        label: 'Ticket stubs - closed, opens 18:00',
        act: () => this.game.hud.toast('CLOSED', 'Ticket Stubs runs 18:00-23:00'),
      });
      return;
    }
    this.setHud('');
    (this.game as any).interact?.offer({
      id: 'ticket-stub-start', x: QX, y: 1, z: 288, r: 9, priority: 5,
      label: `Ticket Stub Heist - 5 stubs, up to ${PAY.heist} dollars`,
      act: () => { void this.startHeist(); },
    });
  }

  private stepPeds(dt: number, camDist: number) {
    let moved = false;
    for (const p of this.peds) {
      const tz = this.slotZ(p.slot);
      const dz = tz - p.z;
      let speed = 0;
      if (Math.abs(dz) > 0.05) {
        const step = Math.sign(dz) * Math.min(Math.abs(dz), 2.2 * dt);
        p.z += step; speed = 2.2; moved = true;
      }
      if (camDist < 120) {
        p.model.object.position.set(p.x, 0, p.z);
        p.model.object.rotation.y = Math.PI;
        p.model.locomote(speed);
        p.model.update(dt);
      }
    }
    if (moved) this.refreshStubs();
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const distSq = dx * dx + dz * dz;
    this.group.visible = distSq < NEAR * NEAR;
    if (!this.group.visible) return;
    const camDist = Math.sqrt(distSq);
    if (this.running) this.game.frameBlips.push(this.blip);
    this.offer();
    this.stepPeds(dt, camDist);
    if (!this.running) { this.setHud(''); return; }
    this.timeLeft -= dt;
    this.pushCd = Math.max(0, this.pushCd - dt);
    if (this.timeLeft <= 0) {
      this.timeLeft = 0;
      this.game.hud.toast('TIME UP', `${this.stolen} of 5 stubs stolen`);
      this.stop(false);
      return;
    }
    this.advanceT -= dt;
    if (this.advanceT <= 0) { this.advanceT = ADVANCE_S; this.advanceQueue(); this.lastRingKey = ''; }
    // 1 Hz: blip, ring and HUD follow the current holder
    this.checkAcc += dt;
    if (this.checkAcc >= 1) {
      this.checkAcc = 0;
      const ti = this.targetIdx();
      if (ti >= 0) {
        const holder = this.peds[ti];
        this.blip.x = QX; this.blip.z = this.slotZ(holder.slot) + SLOT;
        const key = `${ti}:${holder.slot}`;
        if (key !== this.lastRingKey) {
          this.lastRingKey = key; this.lastTarget = ti;
          this.ring.set(QX, 0.06, this.slotZ(holder.slot) + SLOT, 1.1);
          this.ring.setVisible(true);
        }
      }
    }
    this.setHud(`STUBS ${this.stolen}/5  ${Math.ceil(this.timeLeft)}s  BEHIND THE HOLDER TO STEAL`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, stolen: this.stolen,
      timeLeft: Math.round(this.timeLeft), peds: this.peds.length,
      target: this.lastTarget, open: this.openNow(),
    };
  }

  dispose() {
    this.disposed = true;
    this.getaway.dispose();
    this.running = false; this.starting = false;
    this.stubs?.dispose();
    this.ring?.remove();
    this.game.gfx.scene.remove(this.group);
    this.peds.length = 0;
    this.hud?.remove();
    delete (this.game as any).ticketStubHeist;
  }
}
