import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

/**
 * S1698 Wanted Roulette - double the heat or walk free.
 *
 * The fun is a wheel that decides your heat: spin at the precinct desk and the
 * wheel sets your heat up or down, double-or-nothing each round, so you gamble
 * the wanted level instead of hiding. A win wipes 20 heat and pays PAY.job
 * (doubled on a win streak); a loss adds 20 heat and costs PAY.petty. Three
 * wins in a row pay PAY.gig and walk you free. Open 19:00-24:00, on foot.
 */

const CX = 374;
const CZ = 386;
const WHEEL_Z = 384.8;
const NEAR = 300;
const OPEN_H = 19;
const SPIN_TIME = 2.4;
const SEGMENTS = 8;

interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }

export class WantedRoulette implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private ring: InstHandle | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private wheel: THREE.Group | null = null;
  private pointerMat = mats.unique({ color: 0xffd23f, emissive: 0xffd23f, emissiveIntensity: 1.4 });

  private spinning = false;
  private spinT = 0;
  private fromAngle = 0;
  private toAngle = 0;
  private spinWin = false;
  private streak = 0;
  private wins = 0;
  private losses = 0;
  private lastResult = '';
  private acc = 0;
  private shownOpen = -1;

  constructor(private game: Game) {
    (game as any).wantedRoulette = this;
    this.group.name = 'wanted-roulette';
    game.gfx.scene.add(this.group);
    this.build();
    this.makeHud();
    this.registerPhone();
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private geo<T extends THREE.BufferGeometry>(g: T): T { this.myGeos.push(g); return g; }

  private build() {
    // Desk kit on open ground, clear of the street lanes.
    props.add(this.group, 'desk', { x: CX, z: CZ + 0.6, rotY: 0, text: 'WHEEL', color: 0xffd23f });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: WHEEL_Z - 0.6, text: 'WHEEL', color: 0xffd23f });
    props.add(this.group, 'sign', { x: CX + 4.2, z: CZ + 0.4, rotY: -0.25, text: 'DOUBLE\nOR NOTHING', color: 0xd8322a });
    props.add(this.group, 'lamp', { x: CX - 4.2, z: CZ + 0.6 });
    props.add(this.group, 'crates', { x: CX + 3.4, z: CZ + 1.2, rotY: 0.35 });
    props.add(this.group, 'bench', { x: CX - 3.4, z: CZ + 1.4, rotY: 0.15 });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ + 0.6, scale: 2.2, color: 0xffd23f, owner: this.group });

    // Stand for the wheel (static), wheel spins above it.
    const legMat = mats.std({ color: 0x3a3f47, roughness: 0.5, metalness: 0.6 });
    const legGeo = this.geo(new THREE.BoxGeometry(0.12, 1.6, 0.12));
    for (const dx of [-0.6, 0.6]) {
      const leg = new THREE.Mesh(legGeo, legMat);
      leg.position.set(CX + dx, 0.8, WHEEL_Z);
      leg.castShadow = false;
      this.group.add(leg);
    }
    const base = new THREE.Mesh(this.geo(new THREE.BoxGeometry(1.7, 0.1, 1.1)), legMat);
    base.position.set(CX, 0.05, WHEEL_Z);
    base.castShadow = false;
    this.group.add(base);

    // The wheel: rim, 8 coloured segments, hub and spokes. One mesh per segment.
    const spin = new THREE.Group();
    spin.position.set(CX, 1.65, WHEEL_Z);
    spin.name = 'wanted-roulette-wheel';
    const rim = new THREE.Mesh(this.geo(new THREE.TorusGeometry(0.85, 0.09, 10, 36)), mats.std({ color: 0xd9a72e, roughness: 0.3, metalness: 0.8 }));
    rim.castShadow = false;
    spin.add(rim);
    for (let i = 0; i < SEGMENTS; i++) {
      const seg = new THREE.Mesh(
        this.geo(new THREE.CylinderGeometry(0.8, 0.8, 0.07, 12, 1, false, (i / SEGMENTS) * Math.PI * 2, (Math.PI * 2 / SEGMENTS) - 0.05)),
        mats.std({ color: i % 2 === 0 ? 0x1faa55 : 0xd8322a, roughness: 0.55, emissive: i % 2 === 0 ? 0x0a4422 : 0x441010, emissiveIntensity: 0.6 }),
      );
      seg.rotation.x = Math.PI / 2;
      seg.castShadow = false;
      spin.add(seg);
    }
    const hub = new THREE.Mesh(this.geo(new THREE.CylinderGeometry(0.18, 0.18, 0.16, 16)), mats.std({ color: 0xffd23f, roughness: 0.35, metalness: 0.6 }));
    hub.rotation.x = Math.PI / 2;
    spin.add(hub);
    const spokeMat = mats.std({ color: 0x222222, roughness: 0.4, metalness: 0.5 });
    for (let i = 0; i < 4; i++) {
      const spoke = new THREE.Mesh(this.geo(new THREE.BoxGeometry(1.55, 0.09, 0.09)), spokeMat);
      spoke.rotation.z = (i * Math.PI) / 4;
      spin.add(spoke);
    }
    this.wheel = spin;
    this.group.add(spin);

    // Pointer at the top, fixed so the landing segment reads clearly.
    const pointer = new THREE.Mesh(this.geo(new THREE.ConeGeometry(0.13, 0.34, 8)), this.pointerMat);
    pointer.position.set(CX, 2.62, WHEEL_Z + 0.1);
    pointer.rotation.x = Math.PI;
    pointer.castShadow = false;
    this.group.add(pointer);
    this.group.userData.hero = true;
  }

  private makeHud() {
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private registerPhone() {
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') {
        phone.registerApp({ key: 'wheel', name: 'WHEEL', glyph: 'W', bg: '#7a5a00', rows: () => this.rows() });
      }
    } catch { /* phone app is optional */ }
  }

  private isOpen(): boolean { return this.game.gfx.timeOfDay >= OPEN_H && this.game.gfx.timeOfDay < 24; }

  private level(): number { return (this.game as any).wanted?.level ?? 0; }

  private heat(): number { return Math.round((this.game as any).wanted?.heat ?? 0); }

  private addHeat(h: number) {
    const w = (this.game as any).wanted;
    if (w && typeof w.addHeat === 'function') { try { w.addHeat(h); } catch { /* heat optional */ } }
  }

  private snd(path: string, vol = 0.55) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, 1, WHEEL_Z) }); } catch { /* audio optional */ }
  }

  /** Begin a spin. Also the entry the on-air test calls via start(). */
  start() { this.spin(); }

  spin() {
    if (this.disposed || this.spinning) return;
    if (this.game.dead || this.game.player.vehicle) {
      this.game.hud.toast('WHEEL', 'Step out of the car to spin, on foot');
      return;
    }
    this.spinning = true;
    this.spinT = 0;
    this.spinWin = Math.random() < 0.5;
    // Land on a segment of the chosen kind: even segments win, odd lose.
    // Cylinder theta maps to wheel-plane angle theta - pi/2 after rotation.x,
    // so segment idx centre meets the top pointer when rotation.z = pi - theta.
    const idx = this.spinWin ? 2 * Math.floor(Math.random() * 4) : 2 * Math.floor(Math.random() * 4) + 1;
    const target = Math.PI - (idx + 0.5) * (Math.PI * 2 / SEGMENTS);
    this.fromAngle = this.wheel?.rotation.z ?? 0;
    this.toAngle = this.fromAngle - Math.PI * 2 * (3 + Math.floor(Math.random() * 3)) + this.normAngle(target - this.fromAngle);
    this.snd('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    this.game.hud.toast('WHEEL SPINNING', this.streak > 0 ? `Streak x${this.streak} - double or nothing` : 'Even segments wipe heat, red adds it');
  }

  private normAngle(a: number): number { return ((a % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2); }

  /** Cancel a live spin without a payout; also ends a streak run for the test. */
  stop() {
    if (this.spinning) {
      this.spinning = false;
      this.game.hud.toast('WHEEL STOPPED', 'Spin cancelled - no heat changed');
    }
  }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private settle() {
    this.spinning = false;
    if (this.spinWin) {
      this.streak++;
      this.wins++;
      const pay = PAY.job * Math.pow(2, this.streak - 1);
      this.addHeat(-20);
      this.game.bus.emit('cash', { amount: pay, reason: 'wanted roulette win' });
      if (this.streak >= 3) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'wanted roulette three wins' });
        const w = (this.game as any).wanted;
        if (w && typeof w.clear === 'function') { try { w.clear(); } catch { this.addHeat(-999); } }
        else this.addHeat(-999);
        this.lastResult = `THREE WINS - walk free! +${pay} + ${PAY.gig} dollars`;
        this.game.hud.toast('WALK FREE!', `Three wins - +${pay} and ${PAY.gig} dollars, heat wiped`);
        this.streak = 0;
      } else {
        this.lastResult = `WIN x${this.streak} - heat -20, +${pay} dollars`;
        this.game.hud.toast(`WIN x${this.streak}`, `Heat -20 - +${pay} dollars - spin again to double`);
      }
      this.snd('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
    } else {
      this.streak = 0;
      this.losses++;
      this.addHeat(20);
      this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'wanted roulette loss' });
      this.lastResult = `LOSS - heat +20, -${PAY.petty} dollars`;
      this.game.hud.toast('LOSS', `Heat +20 - -${PAY.petty} dollars - streak gone`);
      this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.55);
    }
  }

  /** Fold / bank a win streak without risking it on another spin. */
  fold() {
    if (this.disposed || this.spinning) return;
    if (this.streak <= 0) { this.game.hud.toast('WHEEL', 'No streak to fold - spin first'); return; }
    const pay = PAY.petty * this.streak;
    this.game.bus.emit('cash', { amount: pay, reason: 'wanted roulette fold' });
    this.game.hud.toast('FOLDED', `Banked the x${this.streak} streak - +${pay} dollars`);
    this.lastResult = `FOLDED x${this.streak} - +${pay} dollars`;
    this.streak = 0;
  }
  collect() { this.fold(); }

  private rows(): PhoneRow[] {
    const open = this.isOpen();
    const rows: PhoneRow[] = [
      { t: this.spinning ? 'Wheel spinning...' : this.lastResult || 'Wanted Roulette', s: `Heat ${this.heat()} - ${this.level()} star${this.level() === 1 ? '' : 's'} - streak x${this.streak}`, c: this.level() > 0 ? '#ff6b6b' : '#ffd23f', dim: !open && !this.spinning },
    ];
    rows.push({
      t: 'Spin the wheel', s: open ? `Win -20 heat + ${PAY.job} dollars (doubles) - loss +20 heat` : `Closed - opens ${OPEN_H}:00`,
      c: '#ffd23f', dim: !open || this.spinning,
      act: () => { if (!open) this.game.hud.toast('WHEEL CLOSED', `Opens ${OPEN_H}:00`); else this.spin(); },
    });
    rows.push({
      t: this.streak > 0 ? `Fold / bank x${this.streak} streak` : 'Fold',
      s: this.streak > 0 ? `Collect ${PAY.petty * this.streak} dollars, end the run` : 'Bank a streak without spinning again',
      c: '#9be15d', dim: this.streak <= 0 || this.spinning, act: () => this.fold(),
    });
    rows.push({ t: 'Three wins', s: `Pays ${PAY.gig} dollars and wipes all heat`, c: '#ff9be1' });
    return rows;
  }

  private stepSpin(d: number) {
    if (!this.spinning || !this.wheel) return;
    this.spinT += d;
    const t = Math.min(1, this.spinT / SPIN_TIME);
    const ease = 1 - Math.pow(1 - t, 3);
    this.wheel.rotation.z = this.fromAngle + (this.toAngle - this.fromAngle) * ease;
    if (t >= 1) {
      this.wheel.rotation.z = this.toAngle;
      this.settle();
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (!this.spinning) this.setHud(''); return; }

    // 1 Hz: track open state only, no per-frame DOM writes from it.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      const o = this.isOpen() ? 1 : 0;
      if (o !== this.shownOpen) this.shownOpen = o;
    }

    this.stepSpin(d);
    if (this.spinning) this.pointerMat.emissiveIntensity = 1.2 + Math.sin(this.game.time * 10) * 0.6;

    this.game.frameBlips.push(this.blip);

    const p = this.game.player.position;
    const distSq = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    if (this.spinning) {
      this.setHud(`WHEEL SPINNING - ${Math.max(0, SPIN_TIME - this.spinT).toFixed(1)}s - streak x${this.streak}`);
      return;
    }
    if (distSq < 30 * 30) {
      if (distSq < 36 && !this.game.player.vehicle && !this.game.dead && this.isOpen()) {
        (this.game as any).interact?.offer({
          id: 'wanted-roulette-spin', x: CX, y: 1, z: CZ, r: 4, priority: 4,
          label: this.streak > 0 ? `Spin again - double x${this.streak}` : `Spin the wheel - win ${PAY.job} dollars, wipe 20 heat`,
          act: () => this.spin(),
        });
        this.setHud(this.streak > 0 ? `WHEEL - streak x${this.streak} - spin to double, fold to bank` : 'WHEEL - 19:00-24:00 - on foot');
      } else if (!this.isOpen()) {
        this.setHud(`WHEEL CLOSED - opens ${OPEN_H}:00`);
      } else {
        this.setHud(this.lastResult || 'WHEEL');
      }
    } else {
      this.setHud('');
    }
  }

  busy() { return this.spinning; }

  debug() {
    return {
      active: this.spinning || this.streak > 0,
      visible: this.group.visible,
      spinning: this.spinning,
      streak: this.streak,
      wins: this.wins,
      losses: this.losses,
      open: this.isOpen(),
      level: this.level(),
      heat: this.heat(),
      lastResult: this.lastResult,
    };
  }

  dispose() {
    this.disposed = true;
    this.spinning = false;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.ring?.remove();
    this.ring = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.pointerMat.dispose();
    delete (this.game as any).wantedRoulette;
  }
}
