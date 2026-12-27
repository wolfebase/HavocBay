import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }

const COST = 20, TIME_S = 180, PLACE_SHOW_S = 5, HOLD_S = 1.5, CATCH_M = 3, ARRIVE_M = 4.5;
const RIVAL_SPEED = 4.3, WORLD_CLAMP = 850;
const DROP_COLOR = '#ffd23f', PICKUP_COLOR = '#3cdc5a', RIVAL_COLOR = '#ff4d4d';

/** S1016 Dead Drop phone app: pay 20 dollars to stash a package where you stand, then race a rival ped
 *  to a pickup blip 100-200 m away and hold to work 1.5 s for PAY.job within 3 minutes.
 *  Collecting while wanted clears 0.5 star (addHeat(-50)). One blip, one rival ped, one ring. */
export class DeadDropApp implements System {
  private group = new THREE.Group();
  private ring!: InstHandle;
  private beam!: InstHandle;
  private pkg!: InstHandle;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private wasOpen = false;
  private opens = 0;
  private live = false;
  private placed = false; // pickup phase reached
  private dropX = 0; private dropZ = 0;
  private pickX = 0; private pickZ = 0;
  private endsAt = 0; private showUntil = 0;
  private rival: CharacterModel | null = null;
  private blip: Blip = { x: 0, z: 0, color: DROP_COLOR, size: 9 };
  private won = 0; private lost = 0;

  constructor(private game: Game) {
    (game as any).deadDropApp = this;
    this.group.name = 'dead-drop';
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: 0, y: 0.06, z: 0, scale: 3, color: DROP_COLOR, owner: this.group });
    this.beam = inst.add('beam', { x: 0, y: 0, z: 0, sx: 1.4, sy: 18, sz: 1.4, color: DROP_COLOR, owner: this.group });
    this.pkg = inst.add('box', { x: 0, y: 0.5, z: 0, sx: 0.9, sy: 0.9, sz: 0.9, color: 0xffd23f, owner: this.group });
    this.ring.setVisible(false); this.beam.setVisible(false); this.pkg.setVisible(false);
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
      this.game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'deaddrop', name: 'DEAD DROP', glyph: 'D', bg: '#3a2a10', rows: () => this.rows() });
      } catch { /* phone app optional */ }
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.live) this.end(false, 'WIPED OUT', 'The drop was lost with you'); });
  }

  busy(): boolean { return this.live; }

  private rows(): PhoneRow[] {
    if (this.disposed) return [{ t: 'Dead Drop closed', dim: true }];
    const pp = this.game.player.position;
    if (this.live) {
      const left = Math.max(0, Math.ceil(this.endsAt - this.game.time));
      const d = this.placed ? Math.round(Math.hypot(pp.x - this.pickX, pp.z - this.pickZ)) : 0;
      const r = this.rival ? Math.round(Math.hypot(this.rival.object.position.x - this.pickX, this.rival.object.position.z - this.pickZ)) : -1;
      return [
        { t: this.placed ? `PICKUP LIVE - ${d} m away` : 'DROP PLACED', s: `${left} s left · payout ${PAY.job} dollars · rival ${r >= 0 ? r + ' m out' : 'on the way'}`, c: '#ffd23f' },
        { t: 'Cancel drop', s: `Refund ${COST} dollars`, act: () => this.cancel() },
        { t: `Career: ${this.won} collected, ${this.lost} lost`, dim: true },
      ];
    }
    const can = this.game.player.cash >= COST && !this.game.dead;
    return [
      { t: 'Dead Drop', s: `Stash here, race the rival ${100}-${200} m to the pickup`, c: '#ffd23f' },
      { t: `Place drop - ${COST} dollars`, s: can ? `Collect ${PAY.job} dollars in ${TIME_S / 60} minutes · wanted? -0.5 star` : 'Not enough cash', dim: !can, act: () => this.placeDrop() },
      { t: `Career: ${this.won} collected, ${this.lost} lost`, dim: true },
      { t: 'How it works', s: 'Tap place, sprint to the green blip, hold the prompt. If the rival gets there first, the drop is gone.', dim: true },
    ];
  }

  private placeDrop() {
    if (this.disposed || this.live || this.game.dead) return;
    if (this.game.player.cash < COST) { this.game.hud.toast('NOT ENOUGH CASH', `${COST} dollars needed`); return; }
    const p = this.game.player.position;
    this.dropX = p.x; this.dropZ = p.z;
    const ang = Math.random() * Math.PI * 2;
    const dist = 120 + Math.random() * 70; // 100-200 m band, biased clear of the drop
    this.pickX = Math.max(-WORLD_CLAMP, Math.min(WORLD_CLAMP, this.dropX + Math.cos(ang) * dist));
    this.pickZ = Math.max(-WORLD_CLAMP, Math.min(WORLD_CLAMP, this.dropZ + Math.sin(ang) * dist));
    this.game.bus.emit('cash', { amount: -COST, reason: 'dead drop fee' });
    this.live = true; this.placed = false;
    this.endsAt = this.game.time + TIME_S;
    this.showUntil = this.game.time + PLACE_SHOW_S;
    this.mark(this.dropX, this.dropZ, DROP_COLOR);
    this.spawnRival();
    this.game.hud.toast('DROP PLACED', `Package stashed - pickup blip in ${PLACE_SHOW_S} s`);
    this.game.bus.emit('mission', { kind: 'start', id: 'dead-drop', text: 'Dead drop: race the rival to the pickup' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 });
  }

  private mark(x: number, z: number, color: string) {
    this.group.visible = true;
    this.ring.set(x, 0.06, z, 3); this.ring.setColor(color as any); this.ring.setVisible(true);
    this.beam.set(x, 0, z, 1); this.beam.setColor(color as any); this.beam.setVisible(true);
    this.pkg.set(x, 0.5, z, 1); this.pkg.setColor(color === DROP_COLOR ? 0xffd23f : 0x3cdc5a); this.pkg.setVisible(true);
    this.blip.x = x; this.blip.z = z; this.blip.color = color;
  }

  private spawnRival() {
    this.removeRival();
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('gang', false, () => 0.61));
      m.object.position.set(this.dropX + 6, 0, this.dropZ + 4);
      m.object.visible = true;
      m.whenReady.then(() => m.locomote(RIVAL_SPEED)).catch(() => {});
      this.group.add(m.object);
      this.rival = m;
    } catch { this.rival = null; }
  }

  private removeRival() {
    if (!this.rival) return;
    try { this.group.remove(this.rival.object); } catch { /* gone */ }
    this.rival = null;
  }

  private cancel() {
    if (!this.live) return;
    this.game.bus.emit('cash', { amount: COST, reason: 'dead drop cancelled' });
    this.end(false, 'DROP CANCELLED', `Refunded ${COST} dollars`);
  }

  private collect() {
    if (!this.live || !this.placed || this.game.dead) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - this.pickX, p.z - this.pickZ) > ARRIVE_M + 1.5) return;
    const wasWanted = this.game.wanted.level > 0;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'dead drop payout' });
    if (wasWanted) { try { this.game.wanted.addHeat(-50); } catch { /* wanted optional */ } }
    this.won++;
    this.end(true, 'PICKUP COLLECTED', wasWanted ? `+${PAY.job} dollars · heat -0.5 star` : `+${PAY.job} dollars`);
  }

  private end(ok: boolean, big: string, small: string) {
    if (!this.live) return;
    this.live = false; this.placed = false;
    this.removeRival();
    this.group.visible = false;
    this.ring.setVisible(false); this.beam.setVisible(false); this.pkg.setVisible(false);
    this.setHud('');
    if (!ok) this.lost++;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'dead-drop' });
    this.game.hud.toast(big, small);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const phone = (gamePhone(this.game) as any);
    const open = !!phone?.open && phone?.app === 'deaddrop';
    if (open && !this.wasOpen) this.opens++;
    this.wasOpen = open;
    if (!this.live) { this.setHud(''); return; }
    if (this.game.time >= this.endsAt) { this.end(false, 'TOO LATE', 'The pickup window closed'); return; }
    if (!this.placed && this.game.time >= this.showUntil) {
      this.placed = true;
      this.mark(this.pickX, this.pickZ, PICKUP_COLOR);
      this.game.hud.toast('PICKUP BLIPPED', `Sprint ${Math.round(Math.hypot(this.pickX - this.game.player.position.x, this.pickZ - this.game.player.position.z))} m - hold ${HOLD_S} s there`);
    }
    // rival races straight for the pickup
    if (this.rival) {
      const o = this.rival.object.position;
      const dx = this.pickX - o.x, dz = this.pickZ - o.z;
      const d = Math.hypot(dx, dz);
      if (d <= CATCH_M) { this.end(false, 'RIVAL TOOK IT', 'The rival reached the pickup first'); return; }
      if (d > 0.5) {
        o.x += (dx / d) * RIVAL_SPEED * dt;
        o.z += (dz / d) * RIVAL_SPEED * dt;
        this.rival.object.rotation.y = Math.atan2(dx, dz);
        this.rival.locomote(RIVAL_SPEED);
        const cam = this.game.gfx.camera.position;
        if (Math.hypot(cam.x - o.x, cam.z - o.z) < 140) this.rival.update(dt);
      } else {
        this.rival.locomote(0);
        const cam = this.game.gfx.camera.position;
        if (Math.hypot(cam.x - o.x, cam.z - o.z) < 140) this.rival.update(dt);
      }
    }
    const pp = this.game.player.position;
    const pd = Math.hypot(pp.x - this.pickX, pp.z - this.pickZ);
    const rd = this.rival ? Math.round(Math.hypot(this.rival.object.position.x - this.pickX, this.rival.object.position.z - this.pickZ)) : -1;
    const left = Math.max(0, Math.ceil(this.endsAt - this.game.time));
    const mm = Math.floor(left / 60), ss = String(left % 60).padStart(2, '0');
    if (!this.placed) this.setHud(`DROP PLACED - pickup blip in ${Math.max(0, Math.ceil(this.showUntil - this.game.time))} s`);
    else this.setHud(`DEAD DROP ${mm}:${ss} · pickup ${Math.round(pd)} m · rival ${rd} m${rd < 20 ? ' - HURRY' : ''}`);
    this.game.frameBlips.push(this.blip);
    if (this.placed && !this.game.player.vehicle && !this.game.dead && pd < ARRIVE_M) {
      (this.game as any).interact?.offer({
        id: 'dead-drop-collect', x: this.pickX, y: 1, z: this.pickZ, r: ARRIVE_M, priority: 6, hold: HOLD_S,
        label: `Collect package - ${PAY.job} dollars`, act: () => this.collect(),
      });
    }
  }

  debug() {
    return {
      active: this.live,
      visible: this.live || this.wasOpen,
      phase: !this.live ? 'idle' : this.placed ? 'pickup' : 'placed',
      opens: this.opens,
      timeLeft: this.live ? Math.max(0, Math.ceil(this.endsAt - this.game.time)) : 0,
      drop: [Math.round(this.dropX), Math.round(this.dropZ)],
      pickup: [Math.round(this.pickX), Math.round(this.pickZ)],
      rival: !!this.rival,
      won: this.won, lost: this.lost,
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false; this.placed = false;
    this.removeRival();
    this.group.visible = false;
    this.ring.remove(); this.beam.remove(); this.pkg.remove();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).deadDropApp;
  }
}

function gamePhone(g: Game): unknown { return (g as any).phone; }
