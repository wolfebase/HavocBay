/**
 * S1853 - Ransom Negotiator: talk him down, or talk him up.
 * Sidewalk desk at (212, 480), 12 m off the z=492 road, 16:00-23:00, on foot. Show spot 227, 2, 480.
 * Each round the captor demands more; stalling lowers the demand but the
 * hostage condition decays, paying ends it clean, refusing starts a chase
 * (+15 heat). Trade money against time and condition instead of just paying.
 * Three settlements with the hostage unharmed (condition >= 40) pays PAY.gig.
 * A condition failure wastes 10 s. At most 3 peds, one blip, 1 Hz tick.
 * game.dialogue / game.phone are optional (?.) - phone rows carry the talks.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 212, CZ = 480; // anchor, on the pavement of the z=492 road
const DX = 212, DZ = 480; // desk, 12 m off the 492 road line; props stay within 3 m so nothing enters the lanes
const NEAR = 300;
const OPEN_H = 16, CLOSE_H = 23;
const UNHARMED = 40;
const CHASE_SECONDS = 12;
const LOCKOUT_SECONDS = 10;
const SAVE_KEY = 'havocbay-ransom-clean';

interface NegPed { model: CharacterModel; x: number; z: number; }

export class RansomNegotiator implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private orbs!: ReturnType<typeof inst.batch>;
  private blip: Blip = { x: DX, z: DZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private starting = false;
  private negotiating = false;
  private chaseT = 0;
  private lockoutT = 0;
  private acc = 0;
  private round = 0;
  private demand = 0;
  private condition = 100;
  private captorName = 'CAPTOR';
  private clean = 0;
  private cases = 0;
  private peds: NegPed[] = [];

  constructor(private game: Game) {
    (game as any).ransomNegotiator = this;
    this.group.name = 'ransom-negotiator';
    game.gfx.scene.add(this.group);
    this.load();
    this.build();
    this.ring = inst.add('ring', { x: DX, y: 0.06, z: DZ, scale: 2.4, color: 0xffd23f, owner: this.group });
    const m = new THREE.Matrix4();
    this.orbs = inst.batch('orb', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(0.28, 0.28, 0.28) });
    for (let i = 0; i < 3; i++) { m.makeTranslation(DX - 1.4 + i * 1.4, 2.6, DZ - 1.2); this.orbs.setMatrixAt(i, m); }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'ransom', name: 'DEAL', glyph: 'D', bg: '#8e2f1f',
        rows: () => this.phoneRows(),
      });
    } catch { /* phone optional */ }
  }

  private build() {
    props.add(this.group, 'desk', { x: DX, z: DZ, rotY: -Math.PI / 2, text: 'DEAL' });
    props.add(this.group, 'lamp', { x: DX + 1, z: DZ + 2 });
    props.add(this.group, 'neon', { x: DX, y: 4.2, z: DZ - 4.5, text: 'DEAL', color: 0xffd23f });
    props.add(this.group, 'crates', { x: DX - 3, z: DZ + 2, rotY: 0.4 });
    props.add(this.group, 'barrels', { x: DX + 4, z: DZ - 2, rotY: 0.2 });
    props.add(this.group, 'bench', { x: DX + 2, z: DZ + 2, rotY: Math.PI / 2 });
    props.add(this.group, 'cart', { x: DX - 4, z: DZ - 2, rotY: -0.3, color: 0xffd23f });
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private onFootNear(x: number, z: number, r: number): boolean {
    const p = this.game.player.position;
    return !this.game.dead && !this.game.player.vehicle && (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
  }
  busy(): boolean { return this.active || this.chaseT > 0; }

  start() { if (!this.disposed && !this.active && this.lockoutT <= 0) this.beginCase(true); }
  stop() { if (this.active) this.endCase(false, 'Called off'); this.chaseT = 0; }

  private phoneRows() {
    if (this.active) return [
      { t: `${this.captorName} - round ${this.round + 1}`, s: `Demand ${this.demand} dollars - hostage ${this.condition}%`, c: '#ffd23f' },
      { t: 'Pay the ransom', s: this.game.player.cash >= this.demand ? `${this.demand} dollars, ends it clean` : `Need ${this.demand} dollars - you have ${Math.floor(this.game.player.cash)}`, act: () => this.pay() },
      { t: 'Stall him', s: 'Demand drops, hostage condition decays', act: () => this.stall() },
      { t: 'Appeal to reason', s: 'Big cut, may backfire and raise the demand', act: () => this.appeal() },
      { t: 'Refuse - walk away', s: 'Chase - 15 heat', act: () => this.refuse() },
    ];
    return [
      { t: 'Ransom desk', s: this.lockoutT > 0 ? `Locked out - ${Math.ceil(this.lockoutT)}s` : this.openHours() ? '16:00-23:00, on foot' : 'Opens 16:00-23:00', c: '#ffd23f' },
      { t: 'Take a case', s: `${this.clean}/3 clean settlements pays ${PAY.gig} dollars`, act: () => { if (!this.active) void this.beginWithIntro(); } },
      { t: 'Settlements', s: `${this.cases} cases - ${this.clean} clean`, c: '#ffd23f' },
    ];
  }

  private async beginWithIntro() {
    if (this.disposed || this.active || this.starting || this.game.dead || this.game.player.vehicle) return;
    if (!this.openHours()) { this.game.hud.toast('DEAL CLOSED', 'Opens 16:00-23:00'); return; }
    if (this.lockoutT > 0) { this.game.hud.toast('DEAL LOCKED OUT', `${Math.ceil(this.lockoutT)} seconds wasted`); return; }
    this.starting = true;
    try {
      const dlg = (this.game as any).dialogue;
      if (dlg && typeof dlg.play === 'function') {
        const pick = await dlg.play([
          { who: 'Fixer', text: 'A captor on the corner has a hostage and a price. Talk him down - or talk him up. Every round costs the hostage.' },
          { who: 'player', text: 'What is in it for me?', choice: [{ label: `Take it - 3 clean saves pays ${PAY.gig} dollars`, value: 'yes' }, { label: 'Not now', value: 'no' }] },
        ]);
        if (pick === 'no' || this.disposed) { this.starting = false; return; }
      }
    } catch { /* dialogue optional */ }
    this.starting = false;
    if (!this.disposed && !this.active) this.beginCase(false);
  }

  private beginCase(force: boolean) {
    if (this.disposed || this.active || this.lockoutT > 0) return;
    if (!force && !this.openHours()) return;
    this.clearPeds();
    const names = ['Mick', 'Rook', 'Vera', 'Doss', 'Kit', 'Hal'];
    this.captorName = names[Math.floor(Math.random() * names.length)].toUpperCase();
    this.demand = 600 + Math.floor(Math.random() * 5) * 150; // 600..1200
    this.condition = 100;
    this.round = 0;
    this.active = true;
    this.spawnPeds();
    this.game.bus.emit('mission', { kind: 'start', id: 'ransom-negotiator', text: `Negotiate with ${this.captorName}` });
    this.game.hud.toast('RANSOM', `${this.captorName} demands ${this.demand} dollars - hostage at 100 percent`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(DX, 1, DZ) });
  }

  private spawnPeds() {
    const spots: [number, number, number][] = [[DX - 1.2, DZ + 1, 0], [DX + 1.4, DZ + 1.6, 1], [DX + 2.6, DZ - 1.4, 0]];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[spots[i][2] ? 'woman' : 'man']);
      m.applyLook(randomLook(i === 0 ? 'gang' : 'casual', spots[i][2] === 1, () => 0.15 + i * 0.17));
      m.object.position.set(spots[i][0], 0, spots[i][1]);
      m.object.rotation.y = Math.atan2(DX - spots[i][0], DZ - spots[i][1]);
      m.whenReady.then(() => { if (!this.disposed) m.play(i === 1 ? 'sit' : 'idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.peds.push({ model: m, x: spots[i][0], z: spots[i][1] });
    }
  }

  private clearPeds() {
    for (const p of this.peds) this.group.remove(p.model.object);
    this.peds.length = 0;
  }

  private bumpRound() {
    this.round++;
    this.demand = Math.max(200, Math.round(this.demand * 1.12)); // each round he asks more
  }

  private stall() {
    if (!this.active || this.negotiating) return;
    this.bumpRound();
    this.demand = Math.max(200, Math.round(this.demand * 0.78));
    this.condition = Math.max(0, this.condition - 10);
    this.game.hud.toast('STALLING', `Demand down to ${this.demand} dollars - hostage ${this.condition} percent`);
    this.checkCondition();
  }

  private appeal() {
    if (!this.active || this.negotiating) return;
    this.bumpRound();
    if (Math.random() < 0.35) {
      this.demand = Math.round(this.demand * 1.3);
      this.condition = Math.max(0, this.condition - 10);
      this.game.hud.toast('BACKFIRED', `${this.captorName} raises it to ${this.demand} dollars - hostage ${this.condition} percent`);
    } else {
      this.demand = Math.max(200, Math.round(this.demand * 0.65));
      this.condition = Math.max(0, this.condition - 5);
      this.game.hud.toast('HE SOFTENS', `Demand down to ${this.demand} dollars - hostage ${this.condition} percent`);
    }
    this.checkCondition();
  }

  private pay() {
    if (!this.active || this.negotiating) return;
    if (this.game.player.cash < this.demand) { this.game.hud.toast('NOT ENOUGH CASH', `${this.demand} dollars needed`); return; }
    const price = this.demand;
    const unharmed = this.condition >= UNHARMED;
    this.game.bus.emit('cash', { amount: -price, reason: 'ransom payment' });
    this.cases++;
    if (unharmed) {
      this.clean++;
      this.save();
      this.game.hud.toast('SETTLED CLEAN', `${price} dollars paid - hostage unharmed (${this.clean}/3)`);
      if (this.clean >= 3) {
        this.clean = 0; this.save();
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'ransom gig - three clean saves' });
        this.game.hud.toast('GIG BANKED', `${PAY.gig} dollars - three hostages home safe`);
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'ransom-negotiator' });
    } else {
      this.game.hud.toast('SETTLED ROUGH', `${price} dollars paid - hostage shaken at ${this.condition} percent`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'ransom-negotiator' });
    }
    this.endCase(false, '');
  }

  private refuse() {
    if (!this.active || this.negotiating) return;
    this.active = false;
    this.cases++;
    this.clearPeds();
    this.chaseT = CHASE_SECONDS;
    try { this.game.wanted.addHeat(15); } catch { /* wanted optional */ }
    this.game.hud.toast('REFUSED', 'Chase on - 15 heat added');
    this.game.bus.emit('mission', { kind: 'fail', id: 'ransom-negotiator' });
    this.setHud('');
  }

  private checkCondition() {
    if (this.active && this.condition <= 0) {
      this.active = false;
      this.cases++;
      this.clearPeds();
      this.lockoutT = LOCKOUT_SECONDS;
      this.game.hud.toast('HOSTAGE LOST', `${LOCKOUT_SECONDS} seconds wasted`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'ransom-negotiator' });
      this.setHud('');
    }
  }

  private endCase(_finished: boolean, _why: string) {
    if (!this.active) return;
    this.active = false;
    this.clearPeds();
    this.setHud('');
  }

  private async negotiate() {
    if (!this.active || this.negotiating) return;
    const dlg = (this.game as any).dialogue;
    if (!dlg || typeof dlg.play !== 'function') { this.stall(); return; } // phone rows carry the talks
    this.negotiating = true;
    try {
      const pick = await dlg.play([
        { who: this.captorName, text: `I want ${this.demand} dollars. Hostage is at ${this.condition} percent. Talk, or we both regret it.` },
        { who: 'player', text: 'What do you want?', choice: [
          { label: `Pay ${this.demand} dollars`, value: 'pay' },
          { label: 'Stall - buy time', value: 'stall' },
          { label: 'Appeal to reason', value: 'appeal' },
          { label: 'Refuse - walk away', value: 'refuse' },
        ] },
      ]);
      if (this.disposed || !this.active) return;
      if (pick === 'pay') this.pay();
      else if (pick === 'stall') this.stall();
      else if (pick === 'appeal') this.appeal();
      else if (pick === 'refuse') this.refuse();
    } catch { /* dialogue optional */ }
    this.negotiating = false;
  }

  private load() { try { const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}'); this.clean = Math.min(2, Math.max(0, Number(s.clean) || 0)); } catch { /* first run */ } }
  private save() { try { localStorage.setItem(SAVE_KEY, JSON.stringify({ clean: this.clean })); } catch { /* private mode */ } }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.ring.setVisible(near && !this.active);
    if (!near) return;
    if (this.lockoutT > 0) { this.lockoutT -= dt; if (this.lockoutT <= 0) { this.lockoutT = 0; this.setHud(''); } }
    if (this.chaseT > 0) {
      this.chaseT -= dt;
      this.setHud(this.chaseT > 0 ? `CHASE - ${Math.ceil(this.chaseT)}s - run` : '');
      if (this.chaseT <= 0) this.chaseT = 0;
      return;
    }
    if (!this.active) {
      if (this.lockoutT <= 0 && this.openHours() && this.onFootNear(DX, DZ, 4)) {
        (this.game as any).interact?.offer({
          id: 'ransom-start', x: DX, y: 1, z: DZ, r: 4, priority: 3,
          label: `Take a ransom case - 3 clean saves pays ${PAY.gig} dollars`,
          act: () => void this.beginWithIntro(),
        });
      } else if (this.lockoutT <= 0) this.setHud('');
      return;
    }
    // 1 Hz negotiation tick: hostage condition decays, demand creeps.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      this.condition = Math.max(0, this.condition - 2);
      if (this.round % 2 === 1) this.demand = Math.max(200, Math.round(this.demand * 1.03));
      if (this.condition <= 0) { this.checkCondition(); return; }
    }
    for (const p of this.peds) p.model.update(dt);
    this.blip.x = DX; this.blip.z = DZ;
    this.game.frameBlips.push(this.blip);
    if (this.onFootNear(DX, DZ, 4)) {
      (this.game as any).interact?.offer({
        id: 'ransom-talk', x: DX, y: 1, z: DZ, r: 4, priority: 4,
        label: `Talk to ${this.captorName} - demand ${this.demand} dollars, hostage ${this.condition}%`,
        act: () => void this.negotiate(),
      });
      this.setHud(`DEAL ${this.round + 1} - demand ${this.demand} - hostage ${this.condition}% - phone: DEAL`);
    } else {
      this.setHud(`DEAL ${this.round + 1} - demand ${this.demand} - hostage ${this.condition}%`);
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, demand: this.demand, condition: this.condition, round: this.round, clean: this.clean, cases: this.cases, chaseT: Math.ceil(this.chaseT), open: this.openHours() };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.negotiating = false;
    this.chaseT = 0;
    this.clearPeds();
    this.orbs.dispose();
    this.game.gfx.scene.remove(this.group); // PropKit geometry/materials are shared and cached: removal only
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).ransomNegotiator;
  }
}
