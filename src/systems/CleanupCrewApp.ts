import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

/**
 * S1347 Cleanup Crew App - scrub the scene, keep the heat down.
 *
 * Pulse OS phone app (key 'cleanup'): pay 20 dollars for a call-out and a
 * crime scene is blipped nearby. At the scene, a hold offer starts the
 * 3-minute clean. Hold-to-scrub earns 10 scrub-seconds per hold; every 30
 * scrub-seconds banks PAY.petty, finishing 180 scrub-seconds banks PAY.gig.
 * Push your luck: scrubbing, real patrol cars within 30 m and a patrol-sweep
 * timer all fill the evidence meter, which slowly cools when no patrol is
 * near. Blowing the meter loses the job and adds 50 heat. Hours 18:00-02:00,
 * on foot only. Markers exist only while a call-out is live; idle there is
 * nothing at (0, 0) or anywhere else - the phone app is the entry point.
 */

const CALLOUT_FEE = 20;
const CLEAN_SECONDS = 180;
const PAY_EVERY = 30;
const SCRUB_HOLD = 10;
const HOLD_TIME = 1.5;
const SCENE_RADIUS = 6;
const STAY_RADIUS = 30;
const PATROL_RADIUS = 30;
const MAX_EVIDENCE = 100;
const OPEN_H = 18, CLOSE_H = 2;
const DEBRIS_N = 6;

interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class CleanupCrewApp implements System {
  static anchor = { x: 0, z: 0, r: 500 };
  private group = new THREE.Group();
  private batch!: InstBatch;
  private ring: ReturnType<typeof inst.add> | null = null;
  private blip: Blip = { x: 0, z: 0, color: '#ff5555', size: 9 };
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private state: 'idle' | 'offered' | 'cleaning' = 'idle';
  private sx = 0;
  private sz = 0;
  private progress = 0;
  private nextPay = PAY_EVERY;
  private evidence = 0;
  private patrolT = 0;
  private patrolSeen = false;
  private acc = 0;
  private cleans = 0;
  private earned = 0;
  private placedAt = -1;

  constructor(private game: Game) {
    (game as any).cleanupCrewApp = this;
    this.group.name = 'cleanup-crew';
    this.game.gfx.scene.add(this.group);
    this.batch = inst.batch('disc', DEBRIS_N, { owner: this.group, base: new THREE.Matrix4().makeScale(1.1, 1, 1.1) });
    this.ring = inst.add('ring', { x: 0, y: 0.06, z: 0, scale: 4, color: 0xff5555, owner: this.group, visible: false });
    this.hideMarkers();
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ff9d9d;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
      this.game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'cleanup', name: 'CLEANUP CREW', glyph: 'C', bg: '#5a1e2e', rows: () => this.rows() });
      } catch { /* phone app is optional */ }
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H || h < CLOSE_H;
  }

  private clock(): string {
    const h = Math.floor(this.game.gfx.timeOfDay);
    return `${String(h).padStart(2, '0')}:00`;
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private hideMarkers(): void {
    this.placedAt = -1;
    this.ring?.setVisible(false);
    this.batch.visible = false;
    this.batch.count = 0;
  }

  private placeMarkers(x: number, z: number): void {
    if (this.placedAt === x * 100000 + z && this.state !== 'idle') return;
    this.placedAt = x * 100000 + z;
    this.ring?.set(x, 0.06, z, 4);
    this.ring?.setVisible(true);
    for (let i = 0; i < DEBRIS_N; i++) {
      const a = (i / DEBRIS_N) * Math.PI * 2 + 0.4;
      const r = 1.6 + (i % 3) * 0.9;
      _m.makeTranslation(x + Math.cos(a) * r, 0.05, z + Math.sin(a) * r);
      this.batch.setMatrixAt(i, _m);
      this.batch.setColorAt(i, _c.setHex(i % 2 ? 0xffd23f : 0xff5555));
    }
    this.batch.visible = true;
    this.batch.count = DEBRIS_N;
  }

  private pickScene(): void {
    const p = this.game.player?.position;
    if (!p || !isFinite(p.x) || !isFinite(p.z)) { this.sx = 0; this.sz = 0; return; }
    const a = Math.random() * Math.PI * 2;
    const d = 50 + Math.random() * 40;
    this.sx = Math.round(p.x + Math.cos(a) * d);
    this.sz = Math.round(p.z + Math.sin(a) * d);
  }

  private accept(free = false): void {
    if (this.disposed || this.state !== 'idle') return;
    if (!this.open()) { this.game.hud.toast('CLEANUP CREW CLOSED', `Call-outs run ${OPEN_H}:00-${CLOSE_H}:00 (now ${this.clock()})`); return; }
    if (!free && this.game.player.cash < CALLOUT_FEE) { this.game.hud.toast('NOT ENOUGH CASH', `${CALLOUT_FEE} dollars call-out fee`); return; }
    if (!free) this.game.bus.emit('cash', { amount: -CALLOUT_FEE, reason: 'cleanup call-out' });
    this.pickScene();
    this.state = 'offered';
    this.blip.x = this.sx; this.blip.z = this.sz;
    this.placeMarkers(this.sx, this.sz);
    this.game.hud.toast('CALL-OUT ACCEPTED', `Crime scene blipped - scrub it before the patrols notice`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 });
  }

  private startClean(): void {
    if (this.disposed || this.state !== 'offered') return;
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT ONLY', 'Park up and scrub on foot'); return; }
    this.state = 'cleaning';
    this.progress = 0;
    this.nextPay = PAY_EVERY;
    this.evidence = 0;
    this.patrolT = 22 + Math.random() * 20;
    this.patrolSeen = false;
    this.game.hud.toast('CLEANING STARTED', `Scrub ${CLEAN_SECONDS}s - every ${PAY_EVERY}s pays ${PAY.petty} dollars, finish pays ${PAY.gig}`);
    this.game.bus.emit('mission', { kind: 'start', id: 'cleanup-crew', text: 'Scrub the crime scene' });
  }

  private scrub(): void {
    if (this.disposed || this.state !== 'cleaning') return;
    if (this.game.player.vehicle) return;
    this.progress += SCRUB_HOLD;
    this.evidence = Math.min(MAX_EVIDENCE, this.evidence + 1.5);
    if (this.progress >= this.nextPay) {
      this.nextPay += PAY_EVERY;
      this.earned += PAY.petty;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'cleanup scrub' });
      this.game.hud.toast('SCRUB PAID', `+${PAY.petty} dollars - ${Math.max(0, CLEAN_SECONDS - this.progress)}s to go`);
    }
    if (this.progress >= CLEAN_SECONDS) this.finish(true);
    else if (this.evidence >= MAX_EVIDENCE) this.finish(false);
  }

  private finish(ok: boolean): void {
    if (this.state === 'idle') return;
    if (ok) {
      this.cleans++;
      this.earned += PAY.gig;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'cleanup crew gig' });
      this.game.hud.toast('SCENE CLEAN', `+${PAY.gig} dollars - no evidence left behind`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'cleanup-crew' });
    } else {
      this.game.hud.toast('EVIDENCE FOUND', 'Job blown - 50 heat');
      try { this.game.wanted?.addHeat(50); } catch { /* wanted optional */ }
      this.game.bus.emit('mission', { kind: 'fail', id: 'cleanup-crew' });
    }
    this.state = 'idle';
    this.progress = 0;
    this.evidence = 0;
    this.hideMarkers();
  }

  start(): void {
    if (this.state === 'idle') this.accept(true);
    else if (this.state === 'offered') this.startClean();
  }

  stop(): void {
    if (this.state === 'idle') return;
    this.state = 'idle';
    this.progress = 0;
    this.evidence = 0;
    this.setHud('');
    this.hideMarkers();
    this.game.bus.emit('mission', { kind: 'abandon', id: 'cleanup-crew' });
  }

  busy(): boolean { return this.state !== 'idle'; }

  private patrolNear(): boolean {
    const vs = this.game.vehicles;
    if (!vs) return false;
    for (let i = 0; i < vs.length; i++) {
      const v = vs[i] as any;
      if (!v || v.destroyed || v === this.game.player.vehicle) continue;
      if (v.kind !== 'police' && !v.spec?.lightbar) continue;
      const p = v.position;
      if (p && (p.x - this.sx) ** 2 + (p.z - this.sz) ** 2 < PATROL_RADIUS * PATROL_RADIUS) return true;
    }
    return false;
  }

  private patrolTick(): void {
    if (this.state !== 'cleaning') return;
    const near = this.patrolNear();
    if (near) {
      this.patrolSeen = true;
      this.evidence = Math.min(MAX_EVIDENCE, this.evidence + 6);
    } else if (!near) {
      this.evidence = Math.max(0, this.evidence - 1.2);
    }
    this.patrolT -= 1;
    if (this.patrolT <= 0) {
      this.patrolT = 18 + Math.random() * 17;
      if (near || Math.random() < 0.55) {
        this.evidence = Math.min(MAX_EVIDENCE, this.evidence + 18);
        this.game.hud.toast('PATROL SWEEP', `Evidence +18 - ${Math.round(this.evidence)}% left`);
      }
    }
    if (this.evidence >= MAX_EVIDENCE) this.finish(false);
  }

  private rows(): PhoneRow[] {
    if (this.disposed) return [{ t: 'Cleanup Crew closed', dim: true }];
    if (this.state === 'cleaning') {
      return [
        { t: 'CLEANING IN PROGRESS', s: `${Math.min(CLEAN_SECONDS, this.progress)}/${CLEAN_SECONDS}s scrubbed - evidence ${Math.round(this.evidence)}%`, c: this.evidence > 65 ? '#ff5555' : '#ffd23f' },
        { t: 'Scrub at the scene', s: 'Hold the prompt at the blipped scene - on foot', c: '#ffd23f' },
        { t: 'Bank and leave early', s: 'Ticks already paid stay paid - no finish bonus', act: () => this.stop() },
      ];
    }
    if (this.state === 'offered') {
      return [
        { t: 'CALL-OUT LIVE', s: `Scene at ${this.sx}, ${this.sz} - blipped on the map`, c: '#ff5555' },
        { t: 'Start the clean', s: `Hold at the scene - ${CLEAN_SECONDS}s, finish pays ${PAY.gig} dollars`, act: () => this.startClean() },
        { t: 'Cancel call-out', s: 'Fee is gone, no heat', act: () => this.stop() },
      ];
    }
    return [
      { t: 'Cleanup Crew', s: this.open() ? `Call-outs ${OPEN_H}:00-${CLOSE_H}:00 - ${CALLOUT_FEE} dollars, finish pays ${PAY.gig} dollars` : `Closed - opens ${OPEN_H}:00-${CLOSE_H}:00 (now ${this.clock()})`, c: '#ff9d9d' },
      { t: 'Accept a call-out', s: this.open() ? `${CALLOUT_FEE} dollars - scene is blipped, scrub it before patrols notice` : 'Outside hours', dim: !this.open(), act: () => this.accept() },
      { t: `Cleans done: ${this.cleans}`, s: this.earned ? `Earned ${this.earned} dollars so far` : 'Every 30s scrubbed pays 40 dollars', dim: true },
    ];
  }

  update(dt: number): void {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    this.acc += d;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.state === 'cleaning') this.patrolTick();
    }
    const p = this.game.player?.position;
    if (!p) { this.setHud(''); return; }
    const dist2 = (p.x - this.sx) ** 2 + (p.z - this.sz) ** 2;
    if (this.state === 'offered') {
      this.blip.x = this.sx; this.blip.z = this.sz;
      this.game.frameBlips.push(this.blip);
      if (!this.game.player.vehicle && !this.game.dead && dist2 < SCENE_RADIUS * SCENE_RADIUS) {
        (this.game as any).interact?.offer({
          id: 'cleanup-crew-start', x: this.sx, y: 1, z: this.sz, r: 6, priority: 4, hold: HOLD_TIME,
          label: `Start the clean - hold, finish +${PAY.gig} dollars`,
          act: () => this.startClean(),
        });
      }
      this.setHud(dist2 < STAY_RADIUS * STAY_RADIUS ? `CRIME SCENE - hold the prompt to start the clean` : '');
    } else if (this.state === 'cleaning') {
      this.blip.x = this.sx; this.blip.z = this.sz;
      this.game.frameBlips.push(this.blip);
      if (!this.game.player.vehicle && !this.game.dead && dist2 < SCENE_RADIUS * SCENE_RADIUS) {
        (this.game as any).interact?.offer({
          id: 'cleanup-crew-scrub', x: this.sx, y: 1, z: this.sz, r: 6, priority: 4, hold: HOLD_TIME,
          label: `Scrub scene - hold, +${SCRUB_HOLD}s (${Math.min(CLEAN_SECONDS, this.progress)}/${CLEAN_SECONDS}s)`,
          act: () => this.scrub(),
        });
      }
      this.setHud(`CLEANING ${Math.min(CLEAN_SECONDS, this.progress)}/${CLEAN_SECONDS}s - EVIDENCE ${Math.round(this.evidence)}%${dist2 > STAY_RADIUS * STAY_RADIUS ? ' - GET BACK TO THE SCENE' : ''}`);
    } else {
      this.setHud('');
    }
  }

  debug() {
    return {
      active: this.state !== 'idle',
      visible: this.state !== 'idle',
      state: this.state,
      progress: this.progress,
      evidence: Math.round(this.evidence),
      scene: [this.sx, this.sz],
      cleans: this.cleans,
      open: this.open(),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.state = 'idle';
    this.setHud('');
    this.batch.dispose();
    this.ring?.remove();
    this.ring = null;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).cleanupCrewApp;
  }
}
