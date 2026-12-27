import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }

interface JobDef {
  id: string;
  name: string;
  blurb: string;
  stars: number;
  color: number;
  css: string;
  contact: string;
  barkLine: string;
}

const TIME_S = 180;
const HOLD_S = 1.5;
const ARRIVE_M = 4.5;
const MIN_DIST = 150;
const MAX_DIST = 300;
const WORLD_CLAMP = 850;
const HOT_HEAT = 25;

const JOBS: JobDef[] = [
  { id: 'hot-car', name: 'HOT-CAR DROP', blurb: 'Dump a stolen ride and vanish', stars: 1, color: 0xffb02e, css: '#ffb02e', contact: 'vex', barkLine: 'Hot car, hot drop. Leave it cold and far from here.' },
  { id: 'witness-run', name: 'WITNESS RUN', blurb: 'Move a witness nobody can find', stars: 2, color: 0xff7a1c, css: '#ff7a1c', contact: 'brisk', barkLine: 'They saw too much. Move them somewhere quiet, fast.' },
  { id: 'turf-raid', name: 'TURF RAID', blurb: 'Hit a rival crew post hard', stars: 3, color: 0xff2d55, css: '#ff2d55', contact: 'ace', barkLine: 'Turf is taken tonight. Go loud, go home rich.' },
];

/** S1079 Danger Pay: a phone-wide app with 3 danger jobs gated by wanted stars.
 *  Take an unlocked job and a blip drops 150-300 m away; hold 1.5 s at the blip
 *  to bank PAY.job x star requirement, +25% when taken at or above its star need. */
export class DangerPayApp implements System {
  private group = new THREE.Group();
  private ring!: InstHandle;
  private beam!: InstHandle;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private wasOpen = false;
  private opens = 0;
  private live = false;
  private job: JobDef | null = null;
  private takenStars = 0;
  private targetX = 0;
  private targetZ = 0;
  private endsAt = 0;
  private acc = 0;
  private done = 0;
  private earned = 0;
  private lastPayout = 0;
  private blip: Blip = { x: 0, z: 0, color: '#ffb02e', size: 9 };

  constructor(private game: Game) {
    (game as any).dangerPayApp = this;
    this.group.name = 'danger-pay';
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: 0, y: 0.06, z: 0, scale: 3.5, color: 0xffb02e, owner: this.group });
    this.beam = inst.add('beam', { x: 0, y: 0, z: 0, sx: 1.6, sy: 20, sz: 1.6, color: 0xffb02e, owner: this.group });
    this.ring.setVisible(false);
    this.beam.setVisible(false);
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
      game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    this.load();
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'dangerpay', name: 'DANGER PAY', glyph: '!', bg: '#7a1400', rows: () => this.rows() });
      } catch { /* phone app optional */ }
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.live) this.end(false, 'WIPED OUT', 'The job was lost with you'); });
  }

  busy(): boolean { return this.live; }

  private stars(): number { return (this.game as any).wanted?.level ?? 0; }

  private basePay(job: JobDef): number { return PAY.job * job.stars; }

  private payout(job: JobDef, takenStars: number): number {
    const base = this.basePay(job);
    return takenStars >= job.stars ? Math.round(base * 1.25) : base;
  }

  private starsText(n: number): string { return n > 0 ? '★'.repeat(n) : 'no stars'; }

  private rows(): PhoneRow[] {
    if (this.disposed) return [{ t: 'Danger Pay closed', dim: true }];
    const cur = this.stars();
    if (this.live && this.job) {
      const left = Math.max(0, Math.ceil(this.endsAt - this.game.time));
      const d = Math.round(Math.hypot(this.game.player.position.x - this.targetX, this.game.player.position.z - this.targetZ));
      return [
        { t: `${this.job.name} - ${this.starsText(this.job.stars)}`, s: `${d} m to blip · ${left} s left · pays ${this.payout(this.job, this.takenStars)} dollars`, c: this.job.css },
        { t: 'Work it', s: `Hold the prompt for ${HOLD_S} s at the blip (on foot)`, dim: true },
        { t: 'Cancel job', s: 'Walk away, keep your nerve', act: () => this.cancel() },
        { t: `Career: ${this.done} jobs banked, ${this.earned} dollars earned`, dim: true },
      ];
    }
    const out: PhoneRow[] = [
      { t: 'DANGER PAY', s: `You are at ${this.starsText(cur)} - hotter jobs pay ${PAY.job} dollars per star`, c: '#ffb02e' },
    ];
    for (const job of JOBS) {
      const unlocked = cur >= job.stars;
      if (unlocked) {
        out.push({
          t: `${job.name} - ${this.starsText(job.stars)}`,
          s: `${job.blurb} · pays ${this.payout(job, cur)} dollars (+25% hot bonus)`,
          c: job.css,
          act: () => this.take(job),
        });
      } else {
        out.push({
          t: `${job.name} - ${this.starsText(job.stars)}`,
          s: `Locked: needs ${this.starsText(job.stars)} - you have ${this.starsText(cur)}`,
          dim: true,
          act: () => this.game.hud.toast('LOCKED', `${job.name} needs ${job.stars} star${job.stars > 1 ? 's' : ''} - you have ${cur}`),
        });
      }
    }
    out.push({ t: `Career: ${this.done} jobs banked, ${this.earned} dollars earned`, dim: true });
    out.push({ t: 'How it works', s: 'Take a job, run to the blip, hold the prompt. The hotter you are, the fatter the pay.', dim: true });
    return out;
  }

  private take(job: JobDef) {
    if (this.disposed || this.live || this.game.dead) return;
    const cur = this.stars();
    if (cur < job.stars) {
      this.game.hud.toast('LOCKED', `${job.name} needs ${job.stars} star${job.stars > 1 ? 's' : ''} - you have ${cur}`);
      return;
    }
    const p = this.game.player.position;
    let x = p.x, z = p.z;
    for (let i = 0; i < 5; i++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = MIN_DIST + Math.random() * (MAX_DIST - MIN_DIST);
      const cx = Math.max(-WORLD_CLAMP, Math.min(WORLD_CLAMP, p.x + Math.cos(ang) * dist));
      const cz = Math.max(-WORLD_CLAMP, Math.min(WORLD_CLAMP, p.z + Math.sin(ang) * dist));
      if (Math.hypot(cx - p.x, cz - p.z) >= MIN_DIST - 10) { x = cx; z = cz; break; }
      x = cx; z = cz;
    }
    this.job = job;
    this.takenStars = cur;
    this.targetX = x;
    this.targetZ = z;
    this.live = true;
    this.endsAt = this.game.time + TIME_S;
    this.group.visible = true;
    this.ring.set(x, 0.06, z, 3.5);
    this.ring.setColor(job.color);
    this.ring.setVisible(true);
    this.beam.set(x, 0, z, 1);
    this.beam.setColor(job.color);
    this.beam.setVisible(true);
    this.blip.x = x; this.blip.z = z; this.blip.color = job.css;
    this.game.bus.emit('mission', { kind: 'start', id: 'danger-pay', text: `Danger Pay: ${job.name}` });
    try { (this.game as any).missions?.bark?.(job.contact as never, job.barkLine); } catch { /* missions optional */ }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* audio optional */ }
    this.game.hud.toast(job.name, `Blip dropped ${Math.round(Math.hypot(x - p.x, z - p.z))} m - pays ${this.payout(job, cur)} dollars`);
  }

  private cancel() {
    if (!this.live) return;
    this.end(false, 'JOB DROPPED', `${this.job?.name ?? 'Job'} abandoned`);
  }

  private complete() {
    if (!this.live || !this.job || this.game.dead) return;
    const pay = this.payout(this.job, this.takenStars);
    const hot = this.takenStars >= this.job.stars;
    this.game.bus.emit('cash', { amount: pay, reason: `danger pay: ${this.job.name}` });
    try { this.game.wanted.addHeat(HOT_HEAT); } catch { /* wanted optional */ }
    this.done++;
    this.earned += pay;
    this.lastPayout = pay;
    this.save();
    try { (this.game as any).missions?.bark?.(this.job.contact as never, hot ? 'Paid in full, and hot. Spend it before the heat finds you.' : 'Done. Stay lucky out there.'); } catch { /* missions optional */ }
    this.end(true, 'JOB DONE', `+${pay} dollars${hot ? ' (hot bonus +25%)' : ''} · heat +0.25 star`);
  }

  private end(ok: boolean, big: string, small: string) {
    if (!this.live) return;
    this.live = false;
    this.job = null;
    this.group.visible = false;
    this.ring.setVisible(false);
    this.beam.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'danger-pay' });
    this.game.hud.toast(big, small);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-dangerpay') ?? '{}');
      this.done = Math.max(0, Number(s.done) || 0);
      this.earned = Math.max(0, Number(s.earned) || 0);
    } catch { /* first run */ }
  }

  private save() {
    try { localStorage.setItem('havocbay-dangerpay', JSON.stringify({ done: this.done, earned: this.earned })); } catch { /* private mode */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    const phone = (this.game as any).phone;
    const open = !!phone?.open && (phone as any).app === 'dangerpay';
    if (open && !this.wasOpen) this.opens++;
    this.wasOpen = open;
    if (!this.live || !this.job) { this.setHud(''); return; }
    if (this.game.time >= this.endsAt) { this.end(false, 'TOO LATE', 'The crew lost patience'); return; }
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      const left = Math.max(0, Math.ceil(this.endsAt - this.game.time));
      const d = Math.round(Math.hypot(this.game.player.position.x - this.targetX, this.game.player.position.z - this.targetZ));
      this.setHud(`${this.job.name} · ${this.starsText(this.job.stars)} · ${d} m · ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} · pays ${this.payout(this.job, this.takenStars)} dollars`);
    }
    this.game.frameBlips.push(this.blip);
    const pp = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && Math.hypot(pp.x - this.targetX, pp.z - this.targetZ) < ARRIVE_M) {
      (this.game as any).interact?.offer({
        id: 'danger-pay-work', x: this.targetX, y: 1, z: this.targetZ, r: ARRIVE_M, priority: 6, hold: HOLD_S,
        label: `Work the ${this.job.name} - ${this.payout(this.job, this.takenStars)} dollars`, act: () => this.complete(),
      });
    }
  }

  debug() {
    return {
      active: this.live,
      visible: this.live || this.wasOpen,
      job: this.job?.id ?? null,
      stars: this.stars(),
      takenStars: this.live ? this.takenStars : 0,
      target: this.live ? [Math.round(this.targetX), Math.round(this.targetZ)] : null,
      payout: this.live && this.job ? this.payout(this.job, this.takenStars) : 0,
      opens: this.opens,
      done: this.done,
      earned: this.earned,
      lastPayout: this.lastPayout,
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.job = null;
    this.group.visible = false;
    try { this.ring.remove(); this.beam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).dangerPayApp;
  }
}
