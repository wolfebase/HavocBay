/**
 * S698 [B1] - Business Defend Shift: hold the line at Tide & Spin Laundromat.
 * The fallback in the item (-287, -205) sits inside another feature's plot,
 * so the shift runs at the real front: door (-142, 93), on the z = 82
 * sidewalk, hours 10:00-22:00. An interact.offer starts a 4-minute
 * defence: 4 barricades in order, each with a rival walking in from the
 * street - hold to work 1 s to hold the line (+PAY.petty). A rival with a
 * crate (30%, guaranteed once) breaks a machine after the hold: hold 1 s
 * more to fix it or lose PAY.petty of front income. Let a rival's patience
 * run out and the barricade is lost (+50 heat). Hold at least 3 of 4 to
 * bank PAY.gig plus a day of front income. Consults game.businesses and
 * game.wanted via ?. only. One blip, one ring, one crate handle, 4 peds.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -142, CZ = 93;
const NEAR = 300;
const SHIFT_SECONDS = 240;
const COUNT = 4;
const PATIENCE_SECONDS = 75;
const FIX_SECONDS = 25;
const ROAD_Z = 82;

interface Barricade { x: number; z: number; crate: boolean; }

export class BusinessDefendShift implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private crateH!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a3a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private fixing = false;
  private fixLeft = 0;
  private order: number[] = [0, 1, 2, 3];
  private done = 0;
  private held = 0;
  private lost = 0;
  private broken = 0;
  private timeLeft = 0;
  private patience = 0;
  private shifts = 0;
  private spots: Barricade[] = [];
  private peds: CharacterModel[] = [];
  private rivalVisible = false;

  constructor(private game: Game) {
    (game as any).businessDefendShift = this;
    this.group.name = 'business-defend-shift';
    game.gfx.scene.add(this.group);
    for (let i = 0; i < COUNT; i++) this.spots.push({ x: CX - 12 + i * 8, z: CZ + 0.5, crate: false });
    this.buildFront();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: 0xff5a3a, owner: this.group, visible: false });
    this.crateH = inst.add('box', { x: CX, y: 0.45, z: CZ, sx: 0.8, sy: 0.9, sz: 0.8, color: 0xd8a838, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'You went down mid-shift'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'defend-front', name: 'DEFEND FRONT', glyph: 'D', bg: '#b03a3a',
        rows: () => [
          { t: 'Laundromat defence', s: this.active ? `Barricade ${this.done + 1}/${COUNT} - ${Math.ceil(this.timeLeft)}s left` : '10:00-22:00, 4 barricades, hold 3+ pays gig', c: '#ff5a3a' },
          { t: 'Start defence shift', s: this.active ? 'Shift live' : `All 4 held pays ${PAY.gig} dollars`, act: () => this.startShift() },
        ],
      });
    } catch { /* phone optional */ }
    this.spawnRivals();
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 22; }

  private businessOwned(): boolean {
    try {
      const b = (this.game as any).businesses;
      if (b && typeof b.isOwned === 'function') return b.isOwned('laundromat') === true;
      const d = b?.debug?.() as { owned?: number } | undefined;
      return !!d && typeof d.owned === 'number' && d.owned > 0;
    } catch { return false; }
  }

  private buildFront() {
    // Four barricades on the sidewalk strip in front of the door, a sign
    // and cones on the customer side. Everything stays off the z=82 lanes.
    for (let i = 0; i < COUNT; i++) {
      const s = this.spots[i];
      props.add(this.group, 'barrier', { x: s.x, z: s.z, rotY: 0, color: 0xff5a3a });
      props.add(this.group, 'cones', { x: s.x + 2.6, z: s.z + 0.6, rotY: 0.15, color: 0xff8a3a });
    }
    props.add(this.group, 'sign', { x: CX, z: CZ + 2.2, rotY: Math.PI, scale: 1.2, text: 'TIDE & SPIN\nDEFEND', color: 0x2fd8ff });
    props.add(this.group, 'lamp', { x: CX - 8, z: CZ + 1.5, color: 0xffd98a });
    props.add(this.group, 'lamp', { x: CX + 14.5, z: CZ + 1.5, color: 0xffd98a });
    props.add(this.group, 'crates', { x: CX + 15.5, z: CZ + 1.8, rotY: -0.2, color: 0x2fd8e8 });
  }

  private spawnRivals() {
    for (let i = 0; i < COUNT; i++) {
      try {
        const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
        m.applyLook(randomLook('gang', i % 2 === 1, () => 0.53 + i * 0.17));
        m.object.position.set(this.spots[i].x, 0, ROAD_Z + 4);
        m.object.rotation.y = 0;
        m.object.visible = false;
        m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
        this.group.add(m.object);
        this.peds.push(m);
      } catch { /* ped optional */ }
    }
  }

  private currentSpot(): Barricade { return this.spots[this.order[this.done]] ?? this.spots[0]; }
  private currentRival(): CharacterModel | null { return this.peds[this.order[this.done]] ?? null; }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('DEFEND SHIFT', 'Go to the laundromat door first'); return; }
    if (!this.openHours()) { this.game.hud.toast('FRONT CLOSED', 'Defence shift runs 10:00-22:00'); return; }
    this.active = true; this.fixing = false; this.done = 0; this.held = 0; this.lost = 0; this.broken = 0;
    this.timeLeft = SHIFT_SECONDS; this.patience = PATIENCE_SECONDS;
    this.order = [0, 1, 2, 3];
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = this.order[i]; this.order[i] = this.order[j]; this.order[j] = t;
    }
    for (const s of this.spots) s.crate = Math.random() < 0.3;
    if (!this.spots.some((s) => s.crate)) { this.spots[this.order[1] ?? 1].crate = true; }
    this.showCurrent();
    this.game.bus.emit('mission', { kind: 'start', id: 'business-defend-shift', text: 'Hold 4 barricades at the laundromat - hold to work at each rival' });
    this.game.hud.toast('DEFENCE!', `4 barricades in 4 minutes${this.businessOwned() ? ' - your front' : ' - front on the books'} - hold 3+ for ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  private showCurrent() {
    const s = this.currentSpot();
    this.blip.x = s.x; this.blip.z = s.z + 1.2;
    this.blip.color = this.fixing ? '#ffd23f' : '#ff5a3a'; this.blip.size = 10;
    this.ring.set(s.x, 0.06, s.z + 1.2, 2.2); this.ring.setColor(this.fixing ? 0xffd23a : 0xff5a3a); this.ring.setVisible(true);
    // Rival walks in from the street and stands at the barricade.
    const rival = this.currentRival();
    this.rivalVisible = !!rival;
    if (rival) {
      rival.object.position.set(s.x, 0, ROAD_Z + 4);
      rival.object.rotation.y = Math.PI; // facing south, toward the barricade
      rival.object.visible = true;
      try { rival.play('walk', 0); } catch { /* clip optional */ }
    }
    for (const ped of this.peds) if (ped !== rival) ped.object.visible = false;
    // A crate rival carries the crate in: show it beside the barricade.
    this.crateH.setTRS(s.x + 1.4, 0.45, s.z + 1.0, 0.8, 0.9, 0.8);
    this.crateH.setVisible(s.crate && !this.fixing);
  }

  private holdLine() {
    if (!this.active || this.fixing) return;
    const s = this.currentSpot();
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'laundromat barricade held' });
    this.game.hud.toast(`BARRICADE ${this.held + 1}/${COUNT}`, `Line held - +${PAY.petty} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.blip.x, 1, this.blip.z) }); } catch { /* optional */ }
    this.held++;
    const rival = this.currentRival();
    if (rival) { rival.object.visible = false; try { rival.play('idle', 0); } catch { /* optional */ } }
    this.crateH.setVisible(false);
    if (s.crate) {
      this.fixing = true; this.fixLeft = FIX_SECONDS;
      this.broken++;
      this.showCurrentFix();
      this.game.hud.toast('MACHINE BROKEN!', 'The crate smashed a washer - hold to work to fix it or lose 40 dollars');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45, position: new THREE.Vector3(this.blip.x, 1, this.blip.z) }); } catch { /* optional */ }
      return;
    }
    this.advance();
  }

  private showCurrentFix() {
    const s = this.currentSpot();
    this.blip.color = '#ffd23f';
    this.ring.set(s.x, 0.06, s.z + 1.2, 2.2); this.ring.setColor(0xffd23a); this.ring.setVisible(true);
    this.crateH.setTRS(s.x + 1.4, 0.45, s.z + 1.0, 0.8, 0.9, 0.8);
    this.crateH.setVisible(true);
  }

  private fixMachine() {
    if (!this.active || !this.fixing) return;
    this.fixing = false;
    this.game.hud.toast('MACHINE FIXED', 'Washer back in business - no income lost');
    this.advance();
  }

  private loseFix() {
    this.fixing = false;
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'laundromat machine broken' });
    this.game.hud.toast('MACHINE LOST', `Unfixed washer - -${PAY.petty} dollars of front income`);
    this.advance();
  }

  private loseBarricade() {
    this.lost++;
    const s = this.currentSpot();
    this.game.hud.toast('BARRICADE LOST', `${s.x < CX ? 'West' : 'East'} rival broke through - heat rising`);
    try { this.game.wanted.addHeat(50); } catch { /* wanted optional */ }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.blip.x, 1, this.blip.z) }); } catch { /* optional */ }
    const rival = this.currentRival();
    if (rival) rival.object.visible = false;
    this.crateH.setVisible(false);
    this.advance();
  }

  private advance() {
    this.done++; this.fixing = false;
    if (this.done >= COUNT) { this.finishAll(); return; }
    this.patience = PATIENCE_SECONDS;
    this.showCurrent();
  }

  private finishAll() {
    if (this.held >= 3) {
      this.shifts++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'laundromat defence shift complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'business-defend-shift', text: `${this.held}/${COUNT} barricades held - +${PAY.gig} dollars and a day of front income` });
      this.game.hud.toast('FRONT HELD!', `${this.held}/${COUNT} held - +${PAY.gig} dollars and a day of front income`);
      try {
        const biz = (this.game as any).businesses as any;
        if (biz && typeof biz.addIncome === 'function') biz.addIncome('laundromat', 700);
      } catch { /* businesses optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'business-defend-shift', text: `Front overrun - ${this.held}/${COUNT} held` });
      this.game.hud.toast('FRONT OVERRUN', `Only ${this.held}/${COUNT} held - no gig payout`);
    }
    this.endShift(true);
  }

  private endShift(ok: boolean, why = '') {
    if (!this.active) return;
    this.active = false; this.fixing = false; this.rivalVisible = false;
    try { this.ring.setVisible(false); this.crateH.setVisible(false); } catch { /* gone */ }
    for (const p of this.peds) p.object.visible = false;
    this.setHud('');
    if (!ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'business-defend-shift', text: why });
      this.game.hud.toast('SHIFT OVER', why);
    }
  }

  private stepRival(dt: number) {
    const rival = this.currentRival();
    const s = this.currentSpot();
    if (!rival || !rival.object.visible || this.fixing) return;
    const o = rival.object.position;
    const targetZ = s.z - 1.2;
    if (o.z < targetZ) {
      o.z = Math.min(targetZ, o.z + dt * 1.4);
      try { rival.update(dt); } catch { /* not ready */ }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    const pp = this.game.player.position;
    this.group.visible = this.active || Math.hypot(pp.x - CX, pp.z - CZ) < 60;
    if (!camNear && !this.active) { this.setHud(''); return; }

    if (!this.active) {
      if (camNear) {
        this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
        this.ring.setVisible(true);
        if (this.openHours()) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      }
      if (!this.game.dead && !this.game.player.vehicle && (pp.x - CX) ** 2 + (pp.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'defend-shift-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: this.openHours()
            ? `Defend the laundromat - 4 barricades, hold 3+ pays ${PAY.gig} dollars`
            : 'Front closed - defence shift 10:00-22:00',
          act: () => this.startShift(),
        });
      }
      this.setHud(camNear ? `DEFEND THE FRONT - 4 barricades, each ${PAY.petty} dollars, hold 3+ pays ${PAY.gig} dollars - 10:00-22:00` : '');
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endShift(false, `Out of time on barricade ${this.done + 1} of ${COUNT}`); return; }
    if (this.fixing) {
      this.fixLeft -= d;
      if (this.fixLeft <= 0) { this.loseFix(); return; }
    } else {
      this.patience -= d;
      if (this.patience <= 0) { this.loseBarricade(); return; }
    }
    this.stepRival(d);
    this.game.frameBlips.push(this.blip);
    const s = this.currentSpot();
    if (!this.fixing) {
      this.ring.set(s.x, 0.06, s.z + 1.2, 2.2 + Math.sin(this.game.time * 5) * 0.25);
      this.ring.setColor(0xff5a3a);
    }
    const near = (pp.x - this.blip.x) ** 2 + (pp.z - this.blip.z) ** 2 < 12.25;
    if (near && !this.game.dead && !this.game.player.vehicle) {
      if (this.fixing) {
        (this.game as any).interact?.offer({
          id: 'defend-fix-machine', x: this.blip.x, y: 1.3, z: this.blip.z, r: 3.5, priority: 7, hold: 1,
          label: `Fix the broken washer - hold to work - ${Math.ceil(this.fixLeft)}s or lose ${PAY.petty} dollars`,
          act: () => this.fixMachine(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'defend-hold-line', x: this.blip.x, y: 1.3, z: this.blip.z, r: 3.5, priority: 6, hold: 1,
          label: `Hold the line ${this.done + 1}/${COUNT} - hold to work, +${PAY.petty} dollars, rival breaks in ${Math.ceil(this.patience)}s`,
          act: () => this.holdLine(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.fixing
      ? `MACHINE BROKEN - FIX IT - ${Math.ceil(this.fixLeft)}s - ${this.held}/${COUNT} held`
      : `BARRICADE ${this.done + 1}/${COUNT} - ${this.held} held - ${Math.ceil(this.patience)}s to break-in - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(pp.x - this.blip.x, pp.z - this.blip.z))}m`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, done: this.done, held: this.held, lost: this.lost,
      broken: this.broken, fixing: this.fixing, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      patience: Math.max(0, Math.round(this.patience * 10) / 10), shifts: this.shifts, peds: this.peds.length,
      rivalVisible: this.rivalVisible, open: this.openHours(), owned: this.businessOwned(), x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); this.crateH.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).businessDefendShift;
  }
}
