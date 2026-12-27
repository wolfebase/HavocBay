import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = -82, CZ = 188;              // start spot 24 m south of the z = 164 crossing, on the east sidewalk
const NEAR = 300;
const CHASE_T = 240;
const CALM_T = 12;
const IGNORE_T = 15;
const RAM_HEAT = 15;

interface Corner { x: number; z: number }
interface Question { q: string; choices: { label: string; value: string }[]; good: string; }

const CORNERS: Corner[] = [
  { x: -82, z: 164 }, { x: -82, z: 82 }, { x: -82, z: 246 }, { x: 0, z: 164 }, { x: -164, z: 164 },
];

const QUESTIONS: Question[] = [
  { q: 'Morning, driver. You look like you are in a hurry. Where are you headed tonight?', choices: [{ label: 'To visit a friend, officer', value: 'friend' }, { label: 'None of your business', value: 'rude' }, { label: 'I am lost, please help', value: 'lost' }], good: 'lost' },
  { q: 'Your headlight is out. Do you know where the nearest garage is?', choices: [{ label: 'I will fix it first thing', value: 'fix' }, { label: 'It works fine, honestly', value: 'fine' }, { label: 'I do not care', value: 'care' }], good: 'fix' },
  { q: 'Why did you roll through that junction so fast?', choices: [{ label: 'Sorry, I did not see the light', value: 'sorry' }, { label: 'I was in a rush', value: 'rush' }, { label: 'The light was green', value: 'green' }], good: 'sorry' },
  { q: 'Do you have your papers with you, driver?', choices: [{ label: 'Yes, right here', value: 'yes' }, { label: 'I left them at home', value: 'home' }, { label: 'What papers?', value: 'what' }], good: 'yes' },
  { q: 'Last one. Would you like me to escort you the rest of the way, or go easy?', choices: [{ label: 'Escort sounds kind, thank you', value: 'escort' }, { label: 'Just leave me alone', value: 'alone' }, { label: 'I can handle it myself', value: 'self' }], good: 'escort' },
];

export class PoliteChase implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private arch: THREE.Object3D | null = null;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private cars: Vehicle[] = [];
  private active = false;
  private asking = false;
  private fallbackAsk = false;
  private idx = 0;
  private polite = 0;
  private chaseT = 0;
  private calmT = 0;
  private askT = 0;
  private ramCd = 0;
  private ramBurst = 0;
  private acc = 0;
  private token = 0;

  constructor(private game: Game) {
    (game as any).politeChase = this;
    this.group.name = 'polite-chase';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endChase(false, 'BUSTED', 'You went down during the polite chase'); });
  }

  private build() {
    this.arch = props.add(this.group, 'gantry', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'POLITE ZONE', color: 0x35e0ff });
    this.arch.userData.noBatch = true; this.arch.visible = false;
    props.add(this.group, 'neon', { x: CX + 11, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'POLITE ZONE', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX + 12, z: CZ - 6, color: 0xffe0a0 });
    props.add(this.group, 'bench', { x: CX + 13, z: CZ + 5, rotY: -Math.PI / 2, color: 0x8a5a3a });
    props.add(this.group, 'cones', { x: CX + 12.5, z: CZ - 11, rotY: Math.PI / 2, color: 0xff8830 });
    props.add(this.group, 'crates', { x: CX + 13, z: CZ + 10, rotY: 0.2, color: 0x8a6a40 });
    props.add(this.group, 'stall', { x: CX + 13, z: CZ + 16, rotY: -Math.PI / 2, text: 'KNOCK FIRST', color: 0x35e0ff });
  }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 && h < 23; }

  start() {
    if (this.disposed || this.active) return;
    const p = this.game.player.position;
    const kind = 'police';
    this.cars.length = 0;
    for (let i = 0; i < 2; i++) {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(p.x - 14 - i * 8, 0.9, p.z + (i ? -8 : 8)), Math.PI / 2, 0x1a2a44);
      v.driver = 'ai'; v.siren = true;
      this.cars.push(v);
    }
    this.active = true; if (this.arch) this.arch.visible = true; this.asking = false; this.fallbackAsk = false;
    this.idx = 0; this.polite = 0; this.chaseT = CHASE_T; this.calmT = 0; this.ramCd = 0; this.ramBurst = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'polite-chase', text: 'Answer five polite questions' });
    (this.game as any).music?.setMood?.('chase');
    this.game.hud.toast('POLITE CHASE', 'Answer the questions - stay calm');
  }

  private async ask() {
    const q = QUESTIONS[this.idx % QUESTIONS.length];
    const myToken = ++this.token;
    this.asking = true; this.askT = 0;
    const dlg = (this.game as any).dialogue as { play(lines: unknown[]): Promise<string | null> } | undefined;
    if (!dlg?.play) { this.fallbackAsk = true; this.game.hud.toast('OFFICER', q.q); return; }
    try {
      const pick = await dlg.play([
        { who: 'Officer', text: q.q },
        { who: 'player', text: '...', choice: q.choices },
      ]);
      if (this.disposed || myToken !== this.token || !this.active) return;
      this.asking = false; this.fallbackAsk = false;
      if (pick === q.good) this.calmAnswer(); else this.wrongAnswer(pick === null ? 'ignored' : 'wrong');
    } catch { if (myToken === this.token) { this.asking = false; this.fallbackAsk = false; } }
  }

  private calmAnswer() {
    this.polite++;
    this.calmT = CALM_T;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'polite answer' });
    this.game.hud.toast('POLITE', `+${PAY.job} dollars - 12 seconds of calm`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
    this.advance();
  }

  private wrongAnswer(_why: string) {
    this.game.wanted?.addHeat?.(10);
    this.calmT = 0;
    this.game.hud.toast('ROUDY', 'The officer noted that - heat rising');
    this.advance();
  }

  private ram() {
    this.chaseT = Math.max(0, this.chaseT - 10);
    this.game.wanted?.addHeat?.(RAM_HEAT);
    this.ramBurst = 3; this.ramCd = 8;
    this.game.hud.toast('RAMMED', 'Ignoring them costs 10 seconds and heat');
    this.advance();
  }

  private advance() {
    this.token++;
    this.asking = false; this.fallbackAsk = false;
    this.idx++;
    if (this.idx >= CORNERS.length) this.endChase(true, this.polite >= 5 ? 'ALL FIVE POLITE' : 'CHASE DONE', this.polite >= 5 ? `Gig paid: ${PAY.gig} dollars` : `${this.polite} of 5 polite`);
  }

  private endChase(win: boolean, big: string, small: string) {
    if (!this.active) return;
    this.active = false; if (this.arch) this.arch.visible = false; this.asking = false; this.fallbackAsk = false; this.token++;
    if (win && this.polite >= 5) this.game.bus.emit('cash', { amount: PAY.gig, reason: 'polite chase gig' });
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'polite-chase' });
    this.game.hud.toast(big, small);
    this.clearCars();
    this.setHud('');
    (this.game as any).music?.setMood?.('calm');
  }

  stop() { this.endChase(false, 'CHASE ENDED', 'The officers drive on'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private clearCars() {
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
    this.cars.length = 0;
  }

  private driveCop(v: Vehicle, tx: number, tz: number, maxSpeed: number) {
    const p = v.position;
    const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
    const dx = tx - p.x, dz = tz - p.z;
    const dist = Math.hypot(dx, dz);
    const ang = Math.atan2(fz * dx - fx * dz, fx * dx + fz * dz);
    v.input.steer = THREE.MathUtils.clamp(-ang * 2.2, -1, 1);
    const want = Math.min(maxSpeed, Math.max(3, dist * 0.9));
    const sp = Math.abs(v.speed ?? 0);
    if (dist < 3.5 && want <= 4) { v.input.throttle = 0; v.input.handbrake = sp > 1.5; }
    else v.input.throttle = want > sp + 0.5 ? 1 : want < sp - 1 ? -0.6 : 0.25;
    v.input.handbrake = dist < 3.5 && want <= 4 && sp > 1.5;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) return;
    this.group.visible = true;
    const p = this.game.player.position;
    const dStart = Math.hypot(p.x - CX, p.z - CZ);

    if (!this.active && !this.game.dead && this.open() && dStart < 12) {
      (this.game as any).interact?.offer({
        id: 'polite-chase-start', x: CX, y: 1, z: CZ, r: 12, priority: 3, vehicleOk: true,
        label: `Start the polite chase - ${PAY.gig} dollars for five calm answers`,
        act: () => this.start(),
      });
    }

    if (!this.active) {
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.open() ? '#35e0ff' : '#888888';
      this.game.frameBlips.push(this.blip);
      this.setHud(this.open() && dStart < 12 ? 'POLITE CHASE - tap the prompt to start' : '');
      return;
    }

    this.chaseT -= dt; this.calmT = Math.max(0, this.calmT - dt);
    this.ramCd = Math.max(0, this.ramCd - dt); this.ramBurst = Math.max(0, this.ramBurst - dt);
    const corner = CORNERS[this.idx];
    this.blip.x = corner.x; this.blip.z = corner.z; this.blip.color = this.calmT > 0 ? '#66ff99' : '#ffcc33';
    this.game.frameBlips.push(this.blip);
    this.ring.set(corner.x, 0.06, corner.z, 3);
    this.ring.setColor(this.calmT > 0 ? 0x66ff99 : 0xffcc33);
    this.setHud(`POLITE ${this.idx}/5 - ${Math.ceil(this.chaseT)}s${this.calmT > 0 ? ` - CALM ${Math.ceil(this.calmT)}s` : ''}`);

    if (this.chaseT <= 0) { this.endChase(false, 'TIME UP', 'The officers give up - no gig'); return; }
    if (this.game.dead) { this.endChase(false, 'BUSTED', 'You went down during the polite chase'); return; }

    // 1 Hz logic: corner arrival, dialogue ignore timeout, fallback answer.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.asking) {
        this.askT += 1;
        if (this.fallbackAsk && this.askT >= 2) { this.asking = false; this.fallbackAsk = false; this.calmAnswer(); }
        else if (this.askT >= IGNORE_T) { this.token++; this.asking = false; this.ram(); }
      } else if (!this.asking && Math.hypot(p.x - corner.x, p.z - corner.z) < 14 && this.calmT <= 0) {
        void this.ask();
      }
    }
    for (const c of this.cars) if (!c.destroyed) c.siren = this.active && this.calmT <= 0 && !this.asking;
  }

  fixedUpdate(_dt: number) {
    if (!this.active || this.disposed) return;
    const p = this.game.player.position;
    const pv = this.game.player.vehicle;
    const yaw = pv ? pv.yaw : this.game.player.facing;
    const px = Math.sin(yaw), pz = Math.cos(yaw);
    const sideX = -pz, sideZ = px;
    const maxSpeed = this.ramBurst > 0 ? 26 : this.calmT > 0 ? 13 : this.asking ? 9 : 19;
    const corner = CORNERS[this.idx] ?? CORNERS[0];
    if (this.cars[0] && !this.cars[0].destroyed) {
      if (this.asking) this.driveCop(this.cars[0], p.x + sideX * 7, p.z + sideZ * 7, 8);
      else if (this.calmT > 0) this.driveCop(this.cars[0], p.x - px * 12, p.z - pz * 12, 13);
      else this.driveCop(this.cars[0], p.x + sideX * 5, p.z + sideZ * 5, maxSpeed);
    }
    if (this.cars[1] && !this.cars[1].destroyed) {
      if (this.asking) this.driveCop(this.cars[1], p.x - sideX * 7, p.z - sideZ * 7, 8);
      else this.driveCop(this.cars[1], corner.x, corner.z, Math.min(maxSpeed, 16));
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, idx: this.idx, polite: this.polite, left: Math.max(0, Math.ceil(this.chaseT)), asking: this.asking, calm: this.calmT > 0, cars: this.cars.length };
  }

  dispose() {
    this.disposed = true; this.token++;
    this.clearCars();
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).politeChase;
  }
}
