/**
 * S1577 — Dead-Letter Heist: the drop that outruns the sweep.
 * Night relay (20:00-01:00) at the south-west corner of the -246 / 246 crossing. The fun is a relay
 * with a clock: plant a package at a blipped drop, a courier walks to it,
 * checks the manifest and carries it to the next drop. A police sweep every
 * 45 s seizes any package still planted (courier not yet away): +25 heat and
 * 10 s off the 4-minute clock. Plant right after a sweep, or risk the grab —
 * once the courier is carrying, the drop outruns the sweep. Four drops, each
 * pays PAY.job, all four bank PAY.heist. On foot, tap/keyboard via offers.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const HX = -258, HZ = 258; // home corner: 12 m off x=-246 and off z=246 (roads stay free)
const NEAR = 300;
const HEIST_S = 240; // 4 minutes
const SWEEP_S = 45;
const CHECK_S = 6; // manifest check: package planted and vulnerable
const WALK = 2.3; // courier speed m/s
const OPEN_H = 20, CLOSE_H = 1; // 20:00-01:00

// Drops in the south-west quadrant, 12 m off both road lines, clockwise from west.
const DROPS = [
  { x: HX - 12, z: HZ, label: 'WEST DROP' },
  { x: HX, z: HZ + 12, label: 'SOUTH DROP' },
  { x: HX - 24, z: HZ, label: 'FAR WEST DROP' },
  { x: HX, z: HZ, label: 'CORNER DROP' },
];

type Phase = 'awaitPlant' | 'toPickup' | 'check' | 'carry';

const _m = new THREE.Matrix4();

export class DeadLetterHeist implements System {
  static anchor = { x: HX, z: HZ, r: 140 };

  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private active = false;
  private stage = 0; // drop index currently blipped
  private phase: Phase = 'awaitPlant';
  private heistT = 0;
  private sweepT = SWEEP_S;
  private phaseT = 0; // counts down during 'check'
  private hz = 1; // 1 Hz accumulator

  private courier: CharacterModel | null = null;
  private cx = HX - 12; // courier position
  private cz = HZ;
  private hasCourier = false;

  private pkg: InstHandle; // the one package (box)
  private rings: InstHandle[] = [];
  private blip: Blip = { x: HX - 12, z: HZ, color: '#ff4d5e', size: 9 };
  private best = 0;

  constructor(private game: Game) {
    (game as any).deadLetterHeist = this;
    this.group.name = 'dead-letter-heist';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.pkg = inst.add('box', { x: HX, y: 0.45, z: HZ, sx: 0.7, sy: 0.9, sz: 0.7, color: 0xffd23f, owner: this.group, visible: false });
    for (let i = 0; i < DROPS.length; i++) {
      this.rings.push(inst.add('ring', { x: DROPS[i].x, y: 0.06, z: DROPS[i].z, scale: 1.6, color: 0xff4d5e, owner: this.group, visible: false }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-deadletter-best') ?? '{}').best) || 0; } catch { /* first run */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private build() {
    // Home desk in the south-west quadrant + neon DROP, crates and a lamp
    // dressing the corner. Everything >= 12 m off both road lines.
    props.add(this.group, 'desk', { x: HX - 12, z: HZ + 3, rotY: Math.PI / 2, text: 'DEAD\nLETTER', color: 0xff4d5e });
    props.add(this.group, 'neon', { x: HX - 12, y: 4.2, z: HZ + 9, rotY: Math.PI / 2, text: 'DROP', color: 0xff4d5e });
    props.add(this.group, 'crates', { x: HX - 12, z: HZ + 12, rotY: 0.3, color: 0x8a6a40 });
    props.add(this.group, 'crates', { x: HX - 6, z: HZ, rotY: -0.2, color: 0x6f7f8a });
    props.add(this.group, 'lamp', { x: HX - 6, z: HZ + 6 });
    props.add(this.group, 'barrier', { x: HX, z: HZ + 6, rotY: Math.PI / 2, color: 0xff8c1a });
    // Small hand-painted crate stack at each drop, offset west/south so the blip stays clear.
    for (let i = 0; i < DROPS.length; i++) {
      const d = DROPS[i];
      const ox = -2.6;
      const oz = d.z === HZ ? 2.6 : 0;
      props.add(this.group, 'crates', { x: d.x + ox, z: d.z + oz, rotY: i * 0.45, color: 0x8a6a40 });
    }
  }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H || h < CLOSE_H;
  }

  private onFootNear(x: number, z: number, r: number): boolean {
    if (this.game.player.vehicle || this.game.player.health <= 0) return false;
    const p = this.game.player.position;
    return (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
  }

  private async start() {
    if (this.active) return;
    const dlg = (this.game as any).dialogue;
    if (dlg?.play) {
      const pick = await dlg.play([
        { who: 'Wren', text: 'Four dead-letter drops, one courier, sweeps every 45 seconds. Plant it, let them carry it, keep it moving.' },
        { who: 'player', text: 'What do I get?', choice: [{ label: 'Take the relay', value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
      ]);
      if (pick === 'no' || this.disposed) return;
    }
    this.active = true;
    this.stage = 0;
    this.phase = 'awaitPlant';
    this.heistT = HEIST_S;
    this.sweepT = SWEEP_S;
    this.phaseT = 0;
    this.hz = 0;
    this.blip.x = DROPS[0].x; this.blip.z = DROPS[0].z;
    this.game.bus.emit('mission', { kind: 'start', id: 'dead-letter-heist', text: 'Dead-Letter Heist' });
    this.game.hud.toast('DEAD-LETTER HEIST', 'Plant at the red blip');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(HX, 1, HZ) });
  }

  private plant() {
    if (!this.active || this.phase !== 'awaitPlant') return;
    const d = DROPS[this.stage];
    this.phase = 'toPickup';
    this.pkg.set(d.x, 0.45, d.z, 1);
    this.pkg.setColor(0xffd23f);
    this.pkg.setVisible(true);
    // Courier waits at the previous drop (or home) and walks to the package.
    const from = this.stage === 0 ? { x: HX, z: HZ } : DROPS[this.stage - 1];
    this.cx = from.x; this.cz = from.z;
    this.ensureCourier();
    this.game.hud.toast('PLANTED', 'Courier inbound — keep the sweep off it');
  }

  private ensureCourier() {
    if (this.hasCourier) { this.courier!.object.visible = true; return; }
    const m = new CharacterModel(MODELS.woman ?? MODELS.man);
    m.applyLook(randomLook('worker', true, () => 0.31));
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    m.object.position.set(this.cx, 0, this.cz);
    this.group.add(m.object);
    this.courier = m;
    this.hasCourier = true;
  }

  private deliver() {
    const where = this.stage + 1 < DROPS.length ? DROPS[this.stage + 1].label : 'HOME';
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'dead-letter delivery' });
    this.game.hud.toast(`${where} DELIVERED`, `+${PAY.job} dollars`);
    this.pkg.setVisible(false);
    this.stage++;
    if (this.stage >= DROPS.length) { this.finish(); return; }
    this.phase = 'awaitPlant';
    this.blip.x = DROPS[this.stage].x; this.blip.z = DROPS[this.stage].z;
    if (this.courier) this.courier.whenReady.then(() => this.courier?.play('idle', 0)).catch(() => {});
  }

  private finish() {
    this.active = false;
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'dead-letter heist' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'dead-letter-heist' });
    this.game.hud.toast('HEIST BANKED', `+${PAY.heist} dollars`);
    if (this.best < 1) { this.best = 1; try { localStorage.setItem('havocbay-deadletter-best', JSON.stringify({ best: 1 })); } catch { /* private */ } }
    this.setHud('');
  }

  private stop(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.pkg.setVisible(false);
    for (const r of this.rings) r.setVisible(false);
    if (this.courier) this.courier.object.visible = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'dead-letter-heist' });
    if (!ok) this.game.hud.toast('HEIST SCRAPPED', 'The sweep won this one');
    this.setHud('');
  }

  private sweep() {
    this.sweepT = SWEEP_S;
    if (!this.active) return;
    if (this.phase === 'toPickup' || this.phase === 'check') {
      // Package still planted: seized. Courier stands it down at the drop.
      this.phase = 'awaitPlant';
      this.pkg.setVisible(false);
      this.heistT = Math.max(0, this.heistT - 10);
      this.game.wanted?.addHeat?.(25);
      this.game.hud.toast('SWEEP — PACKAGE SEIZED', '+25 heat, -10 seconds. Plant again');
      this.game.bus.emit('crime', { kind: 'dead-letter-seized', heat: 0, position: this.game.player.position.clone() });
    } else if (this.phase === 'carry') {
      this.game.hud.toast('SWEEP MISSED', 'The courier outran it');
    }
  }

  private moveCourier(tx: number, tz: number, d: number): boolean {
    const dx = tx - this.cx, dz = tz - this.cz;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.6) return true;
    const step = Math.min(dist, WALK * d);
    this.cx += (dx / dist) * step;
    this.cz += (dz / dist) * step;
    if (this.courier) {
      this.courier.object.position.set(this.cx, 0, this.cz);
      this.courier.object.rotation.y = Math.atan2(dx, dz);
      this.courier.locomote(WALK);
    }
    return false;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - HX) ** 2 + (cam.z - HZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);

    // Drop rings: blip ring pulses only on the live drop while active.
    for (let i = 0; i < DROPS.length; i++) {
      const show = this.active && i === this.stage;
      if (show) {
        const pulse = 1.5 + Math.sin(this.game.time * 5) * 0.25;
        this.rings[i].set(DROPS[i].x, 0.06, DROPS[i].z, pulse);
        this.rings[i].setColor(this.phase === 'check' ? 0xff2222 : 0xff4d5e);
        this.rings[i].setVisible(true);
      } else if (this.rings[i].visible !== undefined) this.rings[i].setVisible(false);
    }

    if (!this.active) {
      // Start offer at home, on foot, in hours. Something always to do when near.
      if (this.openHours() && this.onFootNear(HX, HZ, 5)) {
        (this.game as any).interact?.offer({
          id: 'dead-letter-start', x: HX, y: 1, z: HZ, r: 5, priority: 3,
          label: `Dead-Letter Heist - ${PAY.heist} dollars`,
          act: () => { void this.start(); },
        });
      }
      this.setHud(this.onFootNear(HX, HZ, 6) && !this.openHours() ? 'DEAD-LETTER 20:00-01:00' : '');
      return;
    }

    // Heist running: one blip, plant offer, sweep clock (1 Hz), courier relay.
    this.game.frameBlips.push(this.blip);
    const cur = DROPS[this.stage];
    if (this.phase === 'awaitPlant' && this.onFootNear(cur.x, cur.z, 4)) {
      (this.game as any).interact?.offer({
        id: 'dead-letter-plant', x: cur.x, y: 1, z: cur.z, r: 4, priority: 4,
        label: `Plant package - ${cur.label}`,
        act: () => this.plant(),
      });
    }
    this.hz += d;
    if (this.hz >= 1) {
      this.hz -= 1;
      this.heistT -= 1;
      this.sweepT -= 1;
      if (this.heistT <= 0) { this.stop(false); return; }
      if (this.sweepT <= 0) this.sweep();
    }

    if (this.phase === 'toPickup') {
      if (this.moveCourier(cur.x, cur.z, d)) {
        this.phase = 'check';
        this.phaseT = CHECK_S;
        this.game.hud.toast('COURIER HERE', 'Checking the manifest - hold it');
      }
    } else if (this.phase === 'check') {
      this.phaseT -= d;
      // Package stays planted (vulnerable) while the manifest is checked.
      if (this.phaseT <= 0) {
        this.phase = 'carry';
        this.pkg.setColor(0xff8c1a);
      }
    } else if (this.phase === 'carry') {
      // Deliveries land at the next drop, or at home on the final leg.
      const next = this.stage + 1 < DROPS.length ? DROPS[this.stage + 1] : { x: HX, z: HZ };
      const arrived = this.moveCourier(next.x, next.z, d);
      // Package rides at the courier's feet until delivery.
      this.pkg.set(this.cx, 0.45, this.cz, 1);
      if (arrived) this.deliver();
    }

    if (!this.active) return; // the last delivery ended it
    const left = Math.max(0, Math.ceil(this.heistT));
    this.setHud(`${DROPS[this.stage].label} ${this.stage + 1}/4 - ${left}s left - sweep in ${Math.max(0, this.sweepT)}s`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      stage: this.stage,
      phase: this.phase,
      timeLeft: Math.ceil(this.heistT),
      sweepIn: this.sweepT,
      hasCourier: this.hasCourier,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.pkg.remove();
    for (const r of this.rings) r.remove();
    this.hud?.remove();
    delete (this.game as any).deadLetterHeist;
  }
}
