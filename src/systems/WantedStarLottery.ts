import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

/**
 * S2570 Wanted Star Lottery - spend heat, win cash.
 *
 * The fun is: wanted stars as tickets. A session costs PAY.petty to enter, then
 * every draw spends one star (100 heat) to pull a drum. The pot grows with
 * every star anyone spends, a star that expires unused is wasted, and a losing
 * draw costs PAY.petty and adds 20 heat - so heat becomes a currency you gamble.
 * One drum is the winner (PAY.gig), one drum is the gold jackpot (PAY.score),
 * and drawing all four drums in a session pays a PAY.gig bonus. Open 19:00-02:00.
 */

const CX = -196;
const CZ = -480;
const NEAR = 300;
const RUN_TIME = 240;
const DRAW_TIME = 1.2;
const DRUM_X = [-9, -3, 3, 9];
const DRUM_Z = CZ + 4.5;
const DRUM_COLORS = [0xd8322a, 0x2f9db8, 0x3cb54a, 0x9b4de0];
const STAR_HEAT = 100;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

function openHour(h: number): boolean { return h >= 19 || h < 2; }

export class WantedStarLottery implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private drums!: InstBatch;
  private selRing: InstHandle | null = null;
  private ball: InstHandle | null = null;
  private kioskRing: InstHandle | null = null;
  private signMat = mats.unique({ color: 0x181018, emissive: 0xffd23f, emissiveIntensity: 1.2 });
  private potMat = mats.unique({ color: 0x222222, emissive: 0xff9b1f, emissiveIntensity: 0.9 });

  private running = false;
  private left = 0;
  private sel = 0;
  private drawn = new Set<number>();
  private bonusPaid = false;
  private winDrum = 0;
  private jackpotDrum = 1;
  private drawing = false;
  private drawT = 0;
  private drawResult: 'win' | 'jackpot' | 'lose' = 'lose';
  private pot = 400;
  private draws = 0;
  private wins = 0;
  private losses = 0;
  private lastResult = '';
  private selCd = 0;
  private potAcc = 0;
  private shownSel = -1;

  constructor(private game: Game) {
    (game as any).wantedStarLottery = this;
    this.group.name = 'wanted-star-lottery';
    this.game.gfx.scene.add(this.group);
    this.myMats.push(this.signMat, this.potMat);
    this.build();
    this.makeHud();
    this.registerPhone();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    this.rollTargets();
    this.poseDrums();
  }

  private geo<T extends THREE.BufferGeometry>(g: T): T { this.myGeos.push(g); return g; }

  private build() {
    // Dressing: one accent (gold) on stall, neon, sign and drums.
    // All on the z = -492 pavement side of the yard, clear of the -164 / -492 road lines.
    props.add(this.group, 'stall', { x: CX + 13, z: CZ - 2, rotY: 0, text: 'STAR\nLOTTO', color: 0xffd23f });
    props.add(this.group, 'neon', { x: CX, y: 4.4, z: CZ - 6.2, text: 'STAR LOTTO', color: 0xffd23f });
    props.add(this.group, 'sign', { x: CX + 13, z: CZ + 5, rotY: -0.3, text: 'SPEND A\nSTAR', color: 0xd8322a });
    props.add(this.group, 'lamp', { x: CX + 16, z: CZ + 9 });
    props.add(this.group, 'lamp', { x: CX + 8, z: CZ + 10 });
    props.add(this.group, 'floodlight', { x: CX + 10, z: CZ + 12, rotY: 0.8 });
    props.add(this.group, 'crates', { x: CX + 12, z: CZ + 8, rotY: 0.35 });
    props.add(this.group, 'barrels', { x: CX + 11, z: CZ + 2, rotY: 0.4, color: 0xd8a03c });

    // Lottery kiosk: counter, posts, striped roof and a glowing star board.
    const frame = mats.std({ color: 0x8a3a2a, roughness: 0.7 });
    const roofMat = mats.std({ color: 0x2a6fd8, roughness: 0.6 });
    const parts: THREE.BufferGeometry[] = [];
    const counter = new THREE.BoxGeometry(4.4, 1.05, 1.4).toNonIndexed(); counter.translate(CX, 0.53, CZ - 1); parts.push(counter);
    for (const dx of [-2, 2]) for (const dz of [-0.55, 0.55]) {
      const post = new THREE.BoxGeometry(0.14, 2.6, 0.14).toNonIndexed(); post.translate(CX + dx, 1.3, CZ - 1 + dz); parts.push(post);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, frame);
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const roof = new THREE.Mesh(this.geo(new THREE.BoxGeometry(5.2, 0.18, 2.4)), roofMat);
    roof.position.set(CX, 2.68, CZ - 1); roof.castShadow = false; roof.matrixAutoUpdate = false; roof.updateMatrix();
    this.group.add(roof);
    const board = new THREE.Mesh(this.geo(new THREE.BoxGeometry(2.2, 1.1, 0.12)), this.signMat);
    board.position.set(CX, 3.6, CZ - 1); board.castShadow = false; board.matrixAutoUpdate = false; board.updateMatrix();
    this.group.add(board);
    const potBox = new THREE.Mesh(this.geo(new THREE.BoxGeometry(1.3, 0.8, 0.1)), this.potMat);
    potBox.position.set(CX + 1.7, 2.4, CZ - 0.28); potBox.castShadow = false; potBox.matrixAutoUpdate = false; potBox.updateMatrix();
    this.group.add(potBox);
    this.group.userData.hero = true;

    // Four draw drums in one instanced batch; a custom drum kind, coloured per drum.
    inst.defineKind('lottery-drum', this.geo(new THREE.CylinderGeometry(0.62, 0.74, 1.3, 14)), mats.std({ color: 0xffffff, roughness: 0.5, metalness: 0.3 }));
    this.drums = inst.batch('lottery-drum', 4, { owner: this.group });
    this.selRing = inst.add('ring', { x: CX, y: 0.06, z: DRUM_Z, scale: 2, color: 0xffd23f, owner: this.group });
    this.ball = inst.add('orb', { x: CX, y: 1.8, z: DRUM_Z, scale: 0.35, color: 0xffd23f, owner: this.group });
    this.kioskRing = inst.add('ring', { x: CX, y: 0.06, z: CZ - 1, scale: 3, color: 0xffd23f, owner: this.group });
    this.ball.setVisible(false);
    this.selRing.setVisible(false);
  }

  private poseDrums() {
    for (let i = 0; i < 4; i++) {
      _q.identity();
      _m.compose(_p.set(CX + DRUM_X[i], 0.65, DRUM_Z), _q, _s.set(1, 1, 1));
      this.drums.setMatrixAt(i, _m);
      this.drums.setColorAt(i, _c.setHex(i === this.jackpotDrum ? 0xffd23f : DRUM_COLORS[i]));
    }
    this.drums.instanceMatrix.needsUpdate = true;
  }

  private rollTargets() {
    this.winDrum = (Math.random() * 4) | 0;
    do { this.jackpotDrum = (Math.random() * 4) | 0; } while (this.jackpotDrum === this.winDrum);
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
        phone.registerApp({ key: 'starlotto', name: 'STAR LOTTO', glyph: 'S', bg: '#7a5a00', rows: () => this.rows() });
      }
    } catch { /* phone app is optional */ }
  }

  private rows() {
    const open = openHour(this.game.gfx.timeOfDay);
    const rows: { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] = [
      { t: this.running ? `Draw running - ${Math.ceil(this.left)}s left` : this.lastResult || 'Wanted Star Lottery', s: `Pot ${Math.round(this.pot)} dollars - ${this.level()} star${this.level() === 1 ? '' : 's'} - drum ${this.sel + 1} of 4`, c: this.level() > 0 ? '#ffd23f' : '#ff6b6b', dim: !open && !this.running },
    ];
    rows.push({ t: 'Enter the draw', s: open ? `Entry ${PAY.petty} dollars - each draw spends one star` : `Closed - opens 19:00`, c: '#ffd23f', dim: !open || this.running, act: () => { if (!open) this.game.hud.toast('STAR LOTTO CLOSED', 'Opens 19:00'); else this.startSession(true); } });
    rows.push({ t: `Draw drum ${this.sel + 1}`, s: `Spend one star - win ${PAY.gig} dollars, jackpot ${PAY.score} dollars`, c: '#9be15d', dim: !this.running || this.drawing || this.level() < 1, act: () => this.draw() });
    rows.push({ t: 'End the draw', s: 'Leave the session early', c: '#ffb3b3', dim: !this.running, act: () => this.stop() });
    return rows;
  }

  private level(): number { return (this.game as any).wanted?.level ?? 0; }
  private heat(): number { return Math.round((this.game as any).wanted?.heat ?? 0); }

  private addHeat(h: number) {
    const w = (this.game as any).wanted;
    if (w && typeof w.addHeat === 'function') { try { w.addHeat(h); } catch { /* heat optional */ } }
  }

  private snd(path: string, vol = 0.55) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, 1, DRUM_Z) }); } catch { /* audio optional */ }
  }

  /** No-arg entry for the on-air test: starts a session without charging. */
  start() { this.startSession(false); }

  private startSession(chargeEntry: boolean) {
    if (this.disposed || this.running) return;
    if (this.game.dead || this.game.player.vehicle) { this.game.hud.toast('STAR LOTTO', 'Step out of the car to enter, on foot'); return; }
    if (chargeEntry && !charge(this.game, PAY.petty, 'star lottery entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to enter`); return; }
    this.running = true;
    this.left = RUN_TIME;
    this.sel = 0;
    this.drawn.clear();
    this.bonusPaid = false;
    this.drawing = false;
    this.rollTargets();
    this.poseDrums();
    this.game.bus.emit('mission', { kind: 'start', id: 'star-lottery', text: 'Star Lottery draw' });
    this.game.hud.toast('STAR LOTTO', `Entry paid - ${RUN_TIME / 60} minutes - drum 1 of 4`);
    this.snd('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.drawing = false;
    this.ball?.setVisible(false);
    this.selRing?.setVisible(false);
    this.game.bus.emit('mission', { kind: 'abandon', id: 'star-lottery' });
    this.setHud('');
  }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private draw() {
    if (this.disposed || !this.running || this.drawing) return;
    if (this.level() < 1) {
      this.game.hud.toast('NO STAR TO SPEND', 'Heat is your ticket - earn a star, then draw');
      return;
    }
    this.addHeat(-STAR_HEAT); // spend one star
    this.pot += PAY.petty; // the pot grows with every star spent
    this.drawn.add(this.sel);
    this.draws++;
    this.drawing = true;
    this.drawT = 0;
    this.drawResult = this.sel === this.jackpotDrum ? 'jackpot' : this.sel === this.winDrum ? 'win' : 'lose';
    this.ball?.setVisible(true);
    this.snd('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
  }

  private settle() {
    this.drawing = false;
    this.ball?.setVisible(false);
    if (this.drawResult === 'jackpot') {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'star lottery jackpot' });
      this.lastResult = `JACKPOT drum ${this.sel + 1} - +${PAY.score} dollars`;
      this.game.hud.toast('JACKPOT!', `Gold drum - +${PAY.score} dollars - one star spent`);
      this.snd('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.65);
    } else if (this.drawResult === 'win') {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'star lottery win' });
      this.lastResult = `WIN drum ${this.sel + 1} - +${PAY.gig} dollars`;
      this.game.hud.toast('WINNING DRUM!', `+${PAY.gig} dollars - one star spent`);
      this.snd('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.65);
    } else {
      this.losses++;
      this.addHeat(20);
      this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'star lottery loss' });
      this.lastResult = `Drum ${this.sel + 1} lost - heat +20, -${PAY.petty} dollars`;
      this.game.hud.toast('LOSS', `Heat +20 - -${PAY.petty} dollars - pick another drum`);
      this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.55);
    }
    if (this.drawResult !== 'lose') this.rollTargets();
    this.poseDrums();
    if (this.drawn.size >= 4 && !this.bonusPaid) {
      this.bonusPaid = true;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'star lottery all four drums' });
      this.game.hud.toast('ALL FOUR DRUMS!', `Bonus +${PAY.gig} dollars`);
    }
  }

  private stepPick(d: number) {
    this.selCd -= d;
    if (this.selCd > 0) return;
    const ax = this.game.input.axis('KeyA', 'KeyD');
    if (ax === 0) return;
    this.selCd = 0.2;
    this.sel = (this.sel + (ax > 0 ? 1 : 3)) % 4;
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (!this.drawing) this.setHud(''); return; }

    this.game.frameBlips.push(this.blip);
    const open = openHour(this.game.gfx.timeOfDay);
    const p = this.game.player.position;
    const distSq = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    const inArea = distSq < 35 * 35;

    // The pot grows while the lot is open - every star spent anywhere feeds it.
    if (open) {
      this.potAcc += d;
      if (this.potAcc >= 5) { this.potAcc = 0; this.pot += 8; }
    }

    // Neon pulse only while near; the kiosk stays lit at the show hour.
    const pulse = 1.1 + Math.sin(this.game.time * 3) * 0.35;
    if (this.signMat.emissiveIntensity !== pulse) this.signMat.emissiveIntensity = pulse;
    if (this.potMat.emissiveIntensity !== pulse) this.potMat.emissiveIntensity = pulse;

    if (this.running) {
      this.left -= d;
      if (this.left <= 0 || !inArea || this.game.dead) {
        if (this.left <= 0) this.game.hud.toast('DRAW OVER', `Pot ${Math.round(this.pot)} dollars - wins ${this.wins}, losses ${this.losses}`);
        this.stop();
        return;
      }
      this.stepPick(d);
      if (!this.drawing && this.sel !== this.shownSel) {
        this.shownSel = this.sel;
        this.selRing?.set(CX + DRUM_X[this.sel], 0.06, DRUM_Z, 2.1);
        this.selRing?.setColor(this.sel === this.jackpotDrum ? 0xffd23f : 0x3cdc5a);
      }
      this.selRing?.setVisible(true);
      this.kioskRing?.setVisible(false);
      if (this.drawing) {
        this.drawT += d;
        const t = Math.min(1, this.drawT / DRAW_TIME);
        this.ball?.set(CX + DRUM_X[this.sel], 1.7 + Math.sin(t * Math.PI * 3) * 0.35 + t * 0.9, DRUM_Z, 0.35 + t * 0.2);
        this.ball?.setColor(this.drawResult === 'lose' ? 0xff5533 : 0xffd23f);
        if (t >= 1) this.settle();
      }
      if (distSq < 30 * 30 && !this.game.player.vehicle) {
        (this.game as any).interact?.offer({
          id: 'star-lotto-draw', x: CX + DRUM_X[this.sel], y: 1, z: DRUM_Z, r: 4, priority: 5, hold: 1.0,
          label: this.level() < 1 ? `Drum ${this.sel + 1} - no star to spend` : `Hold to draw drum ${this.sel + 1} - spend a star`,
          act: () => this.draw(),
        });
      }
      this.setHud(`STAR LOTTO - drum ${this.sel + 1}/4 - pot ${Math.round(this.pot)} - ${Math.ceil(this.left)}s - ${this.level()} star${this.level() === 1 ? '' : 's'}`);
      return;
    }

    this.selRing?.setVisible(false);
    this.shownSel = -1;
    if (inArea) {
      this.kioskRing?.setVisible(true);
      if (distSq < 36 && !this.game.player.vehicle && !this.game.dead && open) {
        (this.game as any).interact?.offer({
          id: 'star-lotto-enter', x: CX, y: 1, z: CZ - 1, r: 4, priority: 4,
          label: `Enter the Star Lottery - ${PAY.petty} dollars - pot ${Math.round(this.pot)} dollars`,
          act: () => this.startSession(true),
        });
        this.setHud(`STAR LOTTO - pot ${Math.round(this.pot)} dollars - spend a star, win ${PAY.gig} dollars`);
      } else {
        this.setHud(open ? (this.lastResult || 'STAR LOTTO - enter at the kiosk') : 'STAR LOTTO CLOSED - opens 19:00');
      }
    } else {
      this.kioskRing?.setVisible(false);
      this.setHud('');
    }
  }

  busy() { return this.running; }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      running: this.running,
      pot: Math.round(this.pot),
      sel: this.sel,
      left: Math.max(0, Math.ceil(this.left)),
      draws: this.draws,
      wins: this.wins,
      losses: this.losses,
      drawn: this.drawn.size,
      open: openHour(this.game.gfx.timeOfDay),
      level: this.level(),
      heat: this.heat(),
      lastResult: this.lastResult,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.selRing?.remove();
    this.selRing = null;
    this.ball?.remove();
    this.ball = null;
    this.kioskRing?.remove();
    this.kioskRing = null;
    this.drums?.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    for (const m of this.myMats) m.dispose();
    this.myMats.length = 0;
    delete (this.game as any).wantedStarLottery;
  }
}
