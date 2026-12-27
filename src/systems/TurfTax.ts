import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -246, CZ = -205;
const SX = CX + 11.5; // sidewalk east of the road at x=-246
const NEAR = 280, ROUND_S = 240, FIGHT_S = 12, TRIBUTE = 30;
const SAVE_KEY = 'havocbay-turftax';
type Stance = '' | 'tribute' | 'ally' | 'won' | 'lost';
interface Boss { name: string; color: number; x: number; z: number; stance: Stance; model: CharacterModel | null; settled: boolean }

export class TurfTax implements System {
  static anchor = { x: -246, z: -205, r: 140 };
  private group = new THREE.Group();
  private bosses: Boss[] = [];
  private ring: InstHandle;
  private blip: Blip = { x: SX, z: CZ, color: '#ff5a3c', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private round = false;
  private roundT = 0;
  private talking = false;
  private fightIdx = -1;
  private fightT = 0;
  private gigs = 0;
  private openState = false;
  private shown = false;

  constructor(private game: Game) {
    (game as any).turfTax = this;
    this.group.name = 'turf-tax';
    this.game.gfx.scene.add(this.group);
    this.load();
    this.build();
    this.ring = inst.add('ring', { x: SX, y: 0.06, z: CZ, scale: 5, color: this.memoryColor(), owner: this.group });
    this.bosses.forEach((b, i) => {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('gang', i % 2 === 1, () => 0.3 + i * 0.17));
      m.object.position.set(b.x, 0, b.z);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      b.model = m;
      this.group.add(m.object);
    });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'turftax', name: 'TURF TAX', glyph: 'T', bg: '#8e2f1f',
        rows: () => [
          { t: 'Turf Tax', s: this.round ? `Round live - ${Math.ceil(this.roundT)}s, ${this.settledCount()}/3 settled` : this.openState ? 'Crews waiting - 12:00-20:00' : 'Closed 12:00-20:00', c: '#ffd23f' },
          { t: 'Start a round', s: `3 bosses - ${PAY.job} dollars each, all 3 pays ${PAY.gig} dollars`, act: () => { void this.startRound(); } },
          ...this.bosses.map((b) => ({ t: b.name, s: b.stance ? `Remembers: ${b.stance}` : 'No history yet', c: '#ffffff' })),
          { t: 'Gigs banked', s: `${this.gigs}`, c: '#7df0a0' },
        ],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stopRound(false); });
  }

  private build() {
    props.add(this.group, 'stall', { x: SX, z: CZ, rotY: -Math.PI / 2, text: 'TURF TAX', color: 0xd8322a });
    props.add(this.group, 'neon', { x: SX + 1, y: 4.2, z: CZ - 6.5, text: 'TAX', color: 0xff5a3c });
    props.add(this.group, 'crates', { x: SX + 2.5, z: CZ + 5.5, rotY: 0.3, color: 0x8a5a3a });
    props.add(this.group, 'crates', { x: SX + 2, z: CZ - 6, rotY: -0.2, color: 0x6b7f8e });
    props.add(this.group, 'barrels', { x: SX + 3, z: CZ + 8, color: 0x2a6fd8 });
    props.add(this.group, 'lamp', { x: SX - 1, z: CZ - 9 });
    props.add(this.group, 'lamp', { x: SX - 1, z: CZ + 9 });
    props.add(this.group, 'cones', { x: SX - 1.5, z: CZ + 3, color: 0xff8c1a });
    const markerMat = mats.uniqueBasic({ color: 0xff5a3c, transparent: true, opacity: 0.9 });
    const marker = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.35, 1.1, 8), markerMat);
    marker.position.set(SX - 1.5, 0.55, CZ);
    marker.castShadow = false;
    (marker as any).userData.noBatch = true;
    this.group.add(marker);
  }

  private memoryColor(): number {
    const allies = this.bosses.filter((b) => b.stance === 'ally').length;
    const foes = this.bosses.filter((b) => b.stance === 'lost' || b.stance === 'won').length;
    if (allies > foes) return 0x3cdc5a;
    if (foes > allies) return 0xff4433;
    return 0xffd23f;
  }

  private load() {
    this.bosses = [
      { name: 'Rico', color: 0xd8322a, x: SX, z: CZ - 6, stance: '', model: null, settled: false },
      { name: 'Mara', color: 0x2fd8ff, x: SX, z: CZ, stance: '', model: null, settled: false },
      { name: 'Duchess', color: 0xb030ff, x: SX, z: CZ + 6, stance: '', model: null, settled: false },
    ];
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}');
      if (Array.isArray(s.stances)) s.stances.forEach((v: unknown, i: number) => { if (this.bosses[i] && (v === 'tribute' || v === 'ally' || v === 'won' || v === 'lost')) this.bosses[i].stance = v as Stance; });
      this.gigs = Number(s.gigs) || 0;
    } catch { /* first run */ }
  }

  private save() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ stances: this.bosses.map((b) => b.stance), gigs: this.gigs })); } catch { /* private mode */ }
  }

  private settledCount() { return this.bosses.filter((b) => b.settled).length; }
  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 20; }
  busy() { return this.round || this.talking || this.fightIdx >= 0; }
  debug() { return { active: this.round || this.talking || this.fightIdx >= 0, visible: this.shown, round: this.round, settled: this.settledCount(), open: this.openState, stances: this.bosses.map((b) => b.stance), gigs: this.gigs }; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private async startRound() {
    if (this.round || this.talking || this.disposed) return;
    if (!this.isOpen()) { this.game.hud.toast('CREWS ASLEEP', 'Turf Tax runs 12:00-20:00'); return; }
    const p = this.game.player.position;
    if (p.x < CX - 30 || p.x > CX + 30 || p.z < CZ - 30 || p.z > CZ + 30) { this.game.hud.toast('TOO FAR', 'Start from the TAX stall'); return; }
    this.round = true; this.roundT = ROUND_S;
    this.bosses.forEach((b) => { b.settled = false; });
    this.game.bus.emit('mission', { kind: 'start', id: 'turf-tax', text: 'Settle all three crews' });
    this.game.hud.toast('TURF TAX', '3 bosses - pay, fight or ally');
  }

  private stopRound(pass: boolean) {
    if (!this.round) return;
    this.round = false; this.fightIdx = -1; this.talking = false;
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'turf-tax' });
    this.setHud('');
  }

  private async talkTo(idx: number) {
    const b = this.bosses[idx];
    if (!this.round || this.talking || b.settled || this.disposed) return;
    if (this.game.player.vehicle || this.game.dead) return;
    this.talking = true;
    const memory = b.stance
      ? b.stance === 'ally' ? `${b.name} waves you in: "Friend of mine. My door stays open."`
        : b.stance === 'tribute' ? `${b.name} nods: "Paid up last time. Respect. But the street still collects."`
        : b.stance === 'won' ? `${b.name} glares: "You beat my crew once. Careful, friend."`
        : `${b.name} spits: "You ran last time. Today you settle it."`
      : `${b.name} steps out from the crates: "Street tax. Pay up, fight, or make a deal. Your call."`;
    let pick: string | null = null;
    try {
      pick = await (this.game as any).dialogue?.play([
        { who: b.name, text: memory },
        { who: 'player', text: 'What do you want from me?', choice: [
          { label: `Pay tribute - ${TRIBUTE} dollars`, value: 'tribute' },
          { label: 'Fight for the corner', value: 'fight' },
          { label: 'Offer an alliance', value: 'ally' },
        ] },
      ]) ?? null;
    } catch { pick = null; }
    if (this.disposed || !this.talking) return;
    this.talking = false;
    if (pick === 'tribute') this.settleTribute(idx);
    else if (pick === 'ally') this.settleAlly(idx);
    else if (pick === 'fight') this.startFight(idx);
    else if (this.round) this.setHud(`TURF TAX - ${this.settledCount()}/3 settled, ${Math.ceil(this.roundT)}s left`);
  }

  private settleTribute(idx: number) {
    const b = this.bosses[idx];
    if (this.game.player.cash < TRIBUTE) { this.game.hud.toast('NOT ENOUGH CASH', `${TRIBUTE} dollars needed for tribute`); return; }
    this.game.bus.emit('cash', { amount: -TRIBUTE, reason: 'turf tribute' });
    b.stance = 'tribute'; b.settled = true; this.save(); this.refreshRing();
    this.payBoss(idx, `${b.name} takes the tribute and waves the crew off`);
  }

  private settleAlly(idx: number) {
    const b = this.bosses[idx];
    b.stance = 'ally'; b.settled = true; this.save(); this.refreshRing();
    this.payBoss(idx, `${b.name} shakes on it - the crew works with you now`);
  }

  private payBoss(idx: number, msg: string) {
    const b = this.bosses[idx];
    this.game.bus.emit('cash', { amount: PAY.job, reason: `turf deal - ${b.name}` });
    this.game.hud.toast(msg, `+${PAY.job} dollars`);
    if (this.bosses.every((x) => x.settled)) {
      this.gigs++; this.save();
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'turf tax - all three crews' });
      this.game.hud.toast('ALL THREE SETTLED', `Gig bonus +${PAY.gig} dollars - the street remembers`);
      this.stopRound(true);
    } else if (this.round) this.setHud(`TURF TAX - ${this.settledCount()}/3 settled, ${Math.ceil(this.roundT)}s left`);
  }

  private startFight(idx: number) {
    this.fightIdx = idx; this.fightT = FIGHT_S;
    this.game.hud.toast('FIGHT', `Reach ${this.bosses[idx].name} in ${FIGHT_S}s - win it or run`);
  }

  private loseFight() {
    const b = this.bosses[this.fightIdx];
    b.stance = 'lost'; this.save(); this.refreshRing();
    this.fightIdx = -1;
    this.roundT = Math.max(0, this.roundT - 10);
    try { this.game.wanted.addHeat(10); } catch { /* wanted optional */ }
    this.game.hud.toast('FIGHT LOST', '10 seconds off the clock and +10 heat');
    if (this.round && this.roundT <= 0) this.stopRound(false);
  }

  private winFight() {
    const idx = this.fightIdx; this.fightIdx = -1;
    const b = this.bosses[idx];
    b.stance = 'won'; b.settled = true; this.save(); this.refreshRing();
    this.payBoss(idx, `${b.name} backs down - grudging respect`);
  }

  private refreshRing() { this.ring.setColor(this.memoryColor()); }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.shown = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = this.shown;
    if (!this.shown) return;
    this.openState = this.isOpen();
    const p = this.game.player.position;
    const nearStall = !this.game.player.vehicle && !this.game.dead && (p.x - SX) ** 2 + (p.z - CZ) ** 2 < 36;

    if (this.round) {
      this.roundT -= d;
      if (this.roundT <= 0) { this.stopRound(false); }
      else {
        const next = this.bosses.find((b) => !b.settled);
        if (next) { this.blip.x = next.x; this.blip.z = next.z; this.blip.color = next.settled ? '#3cdc5a' : '#ff5a3c'; this.game.frameBlips.push(this.blip); }
        if (this.fightIdx >= 0) {
          this.fightT -= d;
          const b = this.bosses[this.fightIdx];
          if (b.model) { b.model.object.position.set(b.x + Math.sin(this.game.time * 2.2) * 1.2, 0, b.z); }
          if (this.fightT <= 0) this.loseFight();
          else if ((p.x - b.x) ** 2 + (p.z - b.z) ** 2 < 9) this.winFight();
          else this.setHud(`FIGHT ${b.name} - reach them in ${Math.max(0, Math.ceil(this.fightT))}s`);
        } else {
          this.setHud(`TURF TAX - ${this.settledCount()}/3 settled, ${Math.ceil(this.roundT)}s left`);
          this.bosses.forEach((b, i) => {
            if (!b.settled && !this.talking && !this.game.player.vehicle && !this.game.dead && (p.x - b.x) ** 2 + (p.z - b.z) ** 2 < 16) {
              (this.game as any).interact?.offer({ id: `turftax-boss-${i}`, x: b.x, y: 1, z: b.z, r: 4, priority: 4, label: `Talk to ${b.name}`, act: () => { void this.talkTo(i); } });
            }
          });
        }
      }
    } else if (nearStall) {
      this.setHud(this.openState ? `TURF TAX - ${this.isOpen() ? 'crews waiting' : 'closed'}` : '');
      (this.game as any).interact?.offer({ id: 'turftax-start', x: SX, y: 1, z: CZ, r: 4, priority: 3, label: this.openState ? `Run the turf tax - ${PAY.job} dollars each, all 3 pays ${PAY.gig} dollars` : 'Turf Tax - closed 12:00-20:00', act: () => { void this.startRound(); } });
    } else if (!this.talking) this.setHud('');

    if (cam.x - SX > -130 && cam.x - SX < 130 && Math.abs(cam.z - CZ) < 130) {
      for (const b of this.bosses) if (b.model && !this.disposed) b.model.update(d);
    }
  }

  dispose() {
    this.disposed = true;
    this.round = false; this.fightIdx = -1; this.talking = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).turfTax;
  }
}
