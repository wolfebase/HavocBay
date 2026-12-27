import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';

const CX = 340, CZ = -44;
const NEAR = 300;
const RUN_TIME = 240;
const SIGHT_DIST = 14;
const NOTICE_DIST = 8;
const DESK_X = 340, DESK_Z = -44;
// The mark paces the x=328 pavement (east kerb, x 338-342), with a short spur into the park.
const ROUTE0: ReadonlyArray<readonly [number, number]> = [[339, -66], [341, -46], [339, -32], [341, -46]]; // along the pavement, 34 m
let ROUTE: Array<readonly [number, number]> = [...ROUTE0]; // a fresh copy for each run: he adds corners when he sees you
const SIGHTINGS: ReadonlyArray<readonly [number, number]> = [
  [339, -62], [341, -46], [339, -34], [339, -62],
];

interface Ped { m: CharacterModel; cx: number; cz: number; r: number; ph: number; speed: number }

export class TailTheTail implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff4d6d', size: 9 };
  private ring: InstHandle;
  private markRing: InstHandle;
  private mark!: CharacterModel;
  private decoys: Ped[] = [];
  private active = false;
  private left = 0;
  private sightIdx = 0;
  private logged = 0;
  private missed = 0;
  private noticed = 0;
  private mx = DESK_X; private mz = DESK_Z; private mDir = 0; private wp = 0;
  private burst = 0; private noticeCd = 0; private sightAcc = 0;
  private wasNear = false; private lostT = 0;
  private starting = false;

  constructor(private game: Game) {
    (game as any).tailTheTail = this;
    this.group.name = 'tail-the-tail';
    this.game.gfx.scene.add(this.group);
    props.add(this.group, 'desk', { x: DESK_X, z: DESK_Z, rotY: -0.35, text: 'TAIL', color: 0xff4d6d });
    props.add(this.group, 'lamp', { x: 338, z: -48 });
    props.add(this.group, 'neon', { x: DESK_X, y: 4.2, z: -46, text: 'TAIL', color: 0xff4d6d });
    props.add(this.group, 'crates', { x: 342, z: -42, rotY: 0.4 });
    props.add(this.group, 'bench', { x: 339, z: -41, rotY: 0.1 });
    props.add(this.group, 'cones', { x: 341, z: -47, rotY: Math.PI / 2 });
    this.ring = inst.add('ring', { x: SIGHTINGS[0][0], y: 0.06, z: SIGHTINGS[0][1], scale: SIGHT_DIST, color: 0xff4d6d, owner: this.group });
    this.ring.setVisible(false);
    this.markRing = inst.add('disc', { x: this.mx, y: 0.05, z: this.mz, scale: 0.9, color: 0xffd23f, owner: this.group });
    this.mark = new CharacterModel(MODELS.man);
    this.mark.applyLook(randomLook('gang', false, () => 0.37));
    this.mark.object.position.set(this.mx, 0, this.mz);
    this.group.add(this.mark.object);
    this.mark.whenReady.then(() => this.mark.play('idle', 0)).catch(() => {});
    const decoySpots: Array<[number, number, number]> = [[339, -47, 3], [341, -41, 3], [338, -44, 2.5]];
    for (let i = 0; i < decoySpots.length; i++) {
      const d = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      d.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.13));
      d.object.position.set(decoySpots[i][0], 0, decoySpots[i][1]);
      this.group.add(d.object);
      d.whenReady.then(() => d.play('idle', 0)).catch(() => {});
      this.decoys.push({ m: d, cx: decoySpots[i][0], cz: decoySpots[i][1], r: decoySpots[i][2], ph: i * 2.1, speed: 0.5 + i * 0.12 });
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'tail', name: 'TAIL', glyph: 'T', bg: '#c0392b',
      rows: () => this.active
        ? [{ t: 'Tail in progress', s: `${this.logged}/4 logged - ${Math.ceil(this.left)}s left`, c: '#ffd23f' }, { t: 'Abort tail', s: 'Give up the run', act: () => this.stop(false) }]
        : [{ t: 'Tail the mark', s: this.open() ? `Open 12:00-20:00 - ${PAY.gig} dollars` : 'Opens 12:00', c: '#ffd23f' }, { t: 'Start a tail', s: `${PAY.gig} dollars`, act: () => this.start() }],
    });
  }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 20; }

  private async start() {
    if (this.active || this.starting || this.disposed) return;
    this.starting = true;
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      try {
        const pick = await dlg.play([
          { who: 'Vex', text: 'A mark has been circling these blocks all morning. Follow him, stay unseen, and log four sightings.' },
          { who: 'player', text: 'How much if I keep him in sight without getting spotted?', choice: [{ label: 'Take the tail', value: 'yes' }, { label: 'Not now', value: 'no' }] },
        ]);
        if (pick === 'no' || this.disposed) { this.starting = false; return; }
      } catch { /* dialogue unavailable: carry on */ }
    }
    this.starting = false;
    this.active = true; this.left = RUN_TIME; this.sightIdx = 0; this.logged = 0; this.missed = 0;
    this.noticed = 0; this.burst = 0; this.noticeCd = 0; this.wasNear = false; this.lostT = 0;
    ROUTE = [...ROUTE0]; this.mx = 339; this.mz = -66; this.wp = 1;
    this.game.bus.emit('mission', { kind: 'start', id: 'tail-the-tail', text: 'Tail the mark: log 3 of 4 sightings unseen' });
    this.game.hud.toast('TAIL STARTED', 'Stay 8 m back. Log 4 sightings.');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private stop(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.ring.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'tail-the-tail' });
    if (ok) this.game.hud.toast('TAIL COMPLETE', `${this.logged} of 4 sightings logged: +${PAY.gig} dollars`);
    else this.game.hud.toast('TAIL LOST', 'The mark got away');
  }

  private notice() {
    if (this.noticeCd > 0) return;
    this.noticeCd = 5; this.noticed++; this.left = Math.max(0, this.left - 10);
    this.burst = 3.5;
    this.game.hud.toast('NOTICED!', 'The mark juked - 10 seconds gone');
    (this.game as any).wanted?.addHeat?.(15);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5 });
    const tgt = ROUTE[this.wp];
    const dx = tgt[0] - this.mx, dz = tgt[1] - this.mz, len = Math.hypot(dx, dz) || 1;
    const px = -dz / len * 12, pz = dx / len * 12;
    ROUTE.splice(this.wp, 0, [Math.round(this.mx + px), Math.round(this.mz + pz)] as unknown as readonly [number, number]);
    if (this.left <= 0) this.stop(false);
  }

  private sightCheck() {
    if (!this.active) return;
    const p = this.game.player.position;
    const s = SIGHTINGS[this.sightIdx];
    if (!s) return;
    const pd = Math.hypot(p.x - this.mx, p.z - this.mz);
    if (pd < NOTICE_DIST) { this.notice(); return; }
    const ps = Math.hypot(p.x - s[0], p.z - s[1]);
    const ms = Math.hypot(this.mx - s[0], this.mz - s[1]);
    if (ps < SIGHT_DIST && ms < 18 && pd > NOTICE_DIST && pd < 40 && !this.game.player.vehicle) {
      this.logged++; this.sightIdx++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'sighting logged' });
      this.game.hud.toast(`SIGHTING ${this.logged}/4`, `+${PAY.job} dollars unseen`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(s[0], 1, s[1]) });
      if (this.sightIdx >= SIGHTINGS.length) { this.stop(this.logged >= 3); return; } // one may be missed
      return;
    }
    if (this.wasNear && ms > 26 && ps >= SIGHT_DIST) {
      this.missed++; this.sightIdx++;
      this.game.hud.toast('SIGHTING MISSED', 'The mark moved on');
      if (this.sightIdx >= SIGHTINGS.length) this.stop(this.logged >= 3);
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    this.noticeCd = Math.max(0, this.noticeCd - d);
    this.burst = Math.max(0, this.burst - d);
    const p = this.game.player.position;
    const hour = this.game.gfx.timeOfDay;
    if (this.active) {
      this.left -= d;
      if (this.left <= 0) { this.stop(false); }
      else {
        this.sightAcc += d;
        if (this.sightAcc >= 1) { this.sightAcc = 0; this.sightCheck(); }
        const s = SIGHTINGS[this.sightIdx];
        if (s) {
          this.ring.set(s[0], 0.06, s[1], SIGHT_DIST * (1 + 0.06 * Math.sin(this.game.time * 3)));
          this.ring.setVisible(true);
          this.blip.x = s[0]; this.blip.z = s[1]; this.blip.color = this.noticeCd > 0 ? '#ff4d4d' : '#ff4d6d';
          this.game.frameBlips.push(this.blip);
        }
        const pd = Math.hypot(p.x - this.mx, p.z - this.mz);
        if (pd > 70) { this.lostT += d; if (this.lostT > 8) { this.stop(false); } }
        else this.lostT = 0;
        this.setHud(`TAIL ${this.logged + this.missed}/4 logged ${this.logged} - ${Math.ceil(this.left)}s - mark ${Math.round(pd)} m - stay 8 m back`);
        const tgt = ROUTE[this.wp] as unknown as [number, number];
        const ddx = tgt[0] - this.mx, ddz = tgt[1] - this.mz, dist = Math.hypot(ddx, ddz);
        if (dist < 1.2) this.wp = (this.wp + 1) % ROUTE.length;
        else {
          this.mDir = Math.atan2(ddx, ddz);
          const speed = this.burst > 0 ? 3.4 : 1.55;
          this.mx += Math.sin(this.mDir) * speed * d; this.mz += Math.cos(this.mDir) * speed * d;
          this.mark.object.position.set(this.mx, 0, this.mz);
          this.mark.object.rotation.y = this.mDir;
          this.mark.locomote(speed);
        }
        const ms = s ? Math.hypot(this.mx - s[0], this.mz - s[1]) : 999;
        this.wasNear = ms < 18;
        this.markRing.set(this.mx, 0.05, this.mz, 0.9 + 0.15 * Math.sin(this.game.time * 4));
        if (this.left < RUN_TIME - 30 && !this.game.dead && !this.game.player.vehicle && (p.x - DESK_X) ** 2 + (p.z - DESK_Z) ** 2 < 36) {
          (this.game as any).interact?.offer({ id: 'tail-the-tail-abort', x: DESK_X, y: 1, z: DESK_Z, r: 6, priority: 4, label: 'Abort tail', act: () => this.stop(false) });
        }
      }
    } else {
      this.ring.setVisible(false);
      this.markRing.set(this.mx, 0.05, this.mz, 0.9);
      this.mark.object.position.set(this.mx, 0, this.mz);
      this.mark.locomote(0);
      if (this.open() && !this.game.dead && !this.game.player.vehicle && (p.x - DESK_X) ** 2 + (p.z - DESK_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'tail-the-tail-start', x: DESK_X, y: 1, z: DESK_Z, r: 6, priority: 3,
          label: `Tail the mark - 4 sightings, ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      } else {
        this.setHud('');
      }
    }
    this.mark.update(d);
    const t = this.game.time;
    for (const q of this.decoys) {
      q.ph += d * q.speed;
      q.m.object.position.set(q.cx + Math.cos(q.ph) * q.r, 0, q.cz + Math.sin(q.ph) * q.r * 0.6);
      q.m.object.rotation.y = -q.ph + Math.PI / 2;
      q.m.locomote(0.8);
      q.m.update(d);
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, sightings: this.logged, missed: this.missed, noticed: this.noticed, left: Math.ceil(this.left), hour: this.game.gfx.timeOfDay };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.ring.remove(); this.markRing.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).tailTheTail;
  }
}
