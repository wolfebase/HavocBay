/**
 * S979 - Dream Parcel Postal Run. Midnight (00:00-04:00) at the moonlit
 * post box (-70, 95): a 4-minute run slipping 4 parcels into sleeping
 * dreamers' dreams, in blip order. Hold 1.5 s at each dream door for
 * PAY.petty ( +25% while wanted); finishing pays PAY.gig. 30% per door a
 * dreamer wakes and chases - caught within 3 m costs 10 s. PigeonPost and
 * the city pedestrians are consulted with ?. only; everything else is
 * self-contained: one merged kiosk, four instanced dream-door marker sets,
 * one CharacterModel chaser, one blip.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const CX = -70, CZ = 95; // post box on the pavement corner, 12 m east of x=-82 and 13 m south of z=82
const RUN_TIME = 240;
const DOORS = 4;
const HOLD = 1.5;
const CATCH_R = 3;
const CATCH_COST = 10;
const WAKE_CHANCE = 0.3;
const CHASE_SPEED = 5.2;
const CHASE_LIFE = 22;
const NEAR = 300;

// Door slots east/south of the kiosk (metres, relative, all >= 8 m from both
// street lines); shuffled each run so the blip order is not always the same walk.
const SLOTS: [number, number][] = [[6, 8], [22, 10], [10, 24], [30, 28], [4, 34], [34, 6]];

interface Door { x: number; z: number; y: number; done: boolean; }

export class DreamParcelRun implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private startRing!: InstHandle;
  private doorRings: InstHandle[] = [];
  private doorBeams: InstHandle[] = [];
  private doorOrbs: InstHandle[] = [];
  private doorBoxes: InstHandle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#b9a7ff', size: 10 };
  private disposed = false;
  private running = false;
  private doors: Door[] = [];
  private idx = 0;
  private timeLeft = 0;
  private earned = 0;
  private lastWanted = false;
  private chaser: CharacterModel | null = null;
  private chaseLeft = 0;
  private chaseCd = 0;
  private wakeHintCd = 0;

  constructor(private game: Game) {
    (game as any).dreamParcelRun = this;
    this.group.name = 'dream-parcel-run';
    this.game.gfx.scene.add(this.group);
    this.buildKiosk();
    this.startRing = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 2.5, color: 0xb9a7ff, owner: this.group });
    for (let i = 0; i < DOORS; i++) {
      this.doorRings.push(inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 2.4, color: 0xb9a7ff, owner: this.group, visible: false }));
      this.doorBeams.push(inst.add('beam', { x: CX, y: 0, z: CZ, sx: 0.5, sy: 14, sz: 0.5, color: 0x8f7bff, owner: this.group, visible: false }));
      this.doorOrbs.push(inst.add('orb', { x: CX, y: 2.2, z: CZ, scale: 0.35, color: 0xffe9b8, owner: this.group, visible: false }));
      this.doorBoxes.push(inst.add('box', { x: CX, y: 0.35, z: CZ, sx: 0.7, sy: 0.5, sz: 0.5, color: 0xd9b24a, owner: this.group, visible: false }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#d8ccff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.endRun(false); });
  }

  busy(): boolean { return this.running; }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  private buildKiosk() {
    // At rest: one PARCEL sign only (parcels are the door boxes, shown only while a run is live).
    props.add(this.group, 'sign', { x: CX, y: 0, z: CZ, text: 'PARCEL', color: 0xb9a7ff, rotY: Math.PI });
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 0 && h < 4;
  }

  private startRun() {
    if (this.running || this.game.dead || this.game.player.vehicle) return;
    const post = this.game.feature<{ busy?: () => boolean }>('PigeonPost');
    if (post?.busy?.() === true) {
      this.game.hud.toast('PIGEON FLYING', 'Wait for the pigeon to land before posting dreams');
      return;
    }
    const slots = [...SLOTS];
    for (let i = slots.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = slots[i]; slots[i] = slots[j]; slots[j] = t;
    }
    this.doors = slots.slice(0, DOORS).map(([dx, dz]) => ({ x: CX + dx, z: CZ + dz, y: this.groundY(CX + dx, CZ + dz), done: false }));
    this.idx = 0; this.timeLeft = RUN_TIME; this.earned = 0; this.running = true;
    this.lastWanted = this.game.wanted.level > 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'dream-parcel-run', text: 'Slip 4 parcels into sleeping dreams' });
    this.game.hud.toast('DREAM PARCEL RUN', '4 doors, 4 minutes - hold at each dream door');
    this.refreshMarkers();
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
  }

  private refreshMarkers() {
    for (let i = 0; i < DOORS; i++) {
      const d = this.doors[i];
      const show = this.running && !!d && !d.done;
      const cur = this.running && i === this.idx;
      if (this.doorRings[i]) {
        this.doorRings[i].setVisible(show);
        if (show) { this.doorRings[i].set(d.x, d.y + 0.08, d.z, cur ? 2.8 : 2.2); this.doorRings[i].setColor(cur ? 0xffe9b8 : 0xb9a7ff); }
        this.doorBeams[i].setVisible(cur);
        if (cur) this.doorBeams[i].set(d.x, d.y, d.z, 1);
        this.doorOrbs[i].setVisible(show);
        if (show) { this.doorOrbs[i].set(d.x, d.y + 2.1, d.z, 0.35); this.doorOrbs[i].setColor(d.done ? 0x3cdc5a : 0xffe9b8); }
        this.doorBoxes[i].setVisible(show);
        if (show) this.doorBoxes[i].set(d.x + 1.1, d.y + 0.35, d.z + 0.6, 1);
      }
    }
    this.startRing.setVisible(!this.running);
  }

  private deliver() {
    if (!this.running || this.game.dead || this.game.player.vehicle) return;
    const d = this.doors[this.idx];
    if (!d || d.done) return;
    d.done = true;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.earned += pay;
    this.game.bus.emit('cash', { amount: pay, reason: 'dream parcel delivered' });
    this.game.hud.toast('PARCEL IN A DREAM', `+${pay} dollars${wanted ? ' (wanted bonus)' : ''} - dreamer ${this.idx + 1}/${DOORS}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(d.x, 1.5, d.z) });
    this.idx++;
    if (Math.random() < WAKE_CHANCE) this.wakeDreamer(d);
    if (this.idx >= DOORS) { this.endRun(true); return; }
    this.refreshMarkers();
  }

  private wakeDreamer(d: Door) {
    this.game.hud.toast('A DREAMER WAKES', 'They saw the parcel - run!');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/alert_001.ogg', { volume: 0.55, position: new THREE.Vector3(d.x, 1.5, d.z) });
    this.dropChaser();
    const m = new CharacterModel(MODELS[Math.random() < 0.5 ? 'man' : 'woman']);
    m.applyLook(randomLook('casual', m.def.id === 'woman'));
    m.object.position.set(d.x + 2, d.y, d.z + 2);
    m.whenReady.then(() => { if (!this.disposed && this.chaser === m) m.play('run', 0); }).catch(() => {});
    this.group.add(m.object);
    this.chaser = m; this.chaseLeft = CHASE_LIFE; this.chaseCd = 0;
  }

  private dropChaser() {
    if (!this.chaser) return;
    this.group.remove(this.chaser.object);
    this.chaser = null; this.chaseLeft = 0;
  }

  private endRun(ok: boolean) {
    if (!this.running) return;
    this.running = false;
    this.dropChaser();
    this.refreshMarkers();
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'dream parcel run complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'dream-parcel-run' });
      this.game.hud.toast('ALL DREAMS DELIVERED', `+${PAY.gig} dollars gig payout - sweet dreams, Havoc Bay`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6 });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'dream-parcel-run' });
      this.game.hud.toast('RUN OVER', `Parcels banked: ${this.earned} dollars - no gig payout`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near || this.running;
    if (!near) { if (!this.running) this.setHud(''); return; }
    const p = this.game.player.position;
    const open = this.inHours();
    const sleepers = (this.game as any).pedestrians?.peds?.length ?? 0;

    if (!this.running) {
      this.startRing.setVisible(true);
      if (open && !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'dream-parcel-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 4,
          label: `Start a dream parcel run - 4 parcels, ${PAY.gig} dollars`,
          act: () => this.startRun(),
        });
      } else if (open) {
        this.setHud(`DREAM POST - ${Math.max(0, Math.floor(4 - this.game.gfx.timeOfDay))}h of moonlight left - ${sleepers} sleepers in the city`);
      } else {
        this.setHud(`DREAM POST - opens at midnight (00:00-04:00) - ${sleepers} sleepers in the city`);
      }
      return;
    }

    // --- active run ---
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.endRun(false); return; }
    if (this.game.dead || this.game.player.vehicle) { this.endRun(false); return; }

    const d = this.doors[this.idx];
    if (d && !d.done) {
      this.blip.x = d.x; this.blip.z = d.z; this.blip.color = '#ffe9b8';
      this.game.frameBlips.push(this.blip);
      const dist = Math.hypot(p.x - d.x, p.z - d.z);
      if (dist < 3.5) {
        (this.game as any).interact?.offer({
          id: `dream-parcel-door-${this.idx}`, x: d.x, y: 1, z: d.z, r: 3.5, priority: 7, hold: HOLD,
          label: `Slip parcel ${this.idx + 1}/${DOORS} into the dream - hold to work - +${this.game.wanted.level > 0 ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
          act: () => this.deliver(),
        });
      }
      if (this.doorRings[this.idx]) {
        const pulse = 2.6 + Math.sin(this.game.time * 5) * 0.25;
        this.doorRings[this.idx].set(d.x, d.y + 0.08, d.z, pulse);
        this.doorOrbs[this.idx].set(d.x, d.y + 2.1 + Math.sin(this.game.time * 3 + this.idx) * 0.15, d.z, 0.35);
      }
      const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
      const wantedNow = this.game.wanted.level > 0;
      if (wantedNow && !this.lastWanted) { this.lastWanted = true; this.game.hud.toast('WANTED BONUS', 'Parcels pay +25% while wanted'); }
      if (!wantedNow) this.lastWanted = false;
      this.setHud(`DREAM PARCEL ${this.idx + 1}/${DOORS} - ${Math.round(dist)}m to the dream door - ${mins}:${String(secs).padStart(2, '0')} left - earned ${this.earned} dollars${wantedNow ? ' - WANTED BONUS' : ''}${this.chaser ? ' - DREAMER CHASING' : ''}`);
    }

    // --- woken dreamer chase ---
    if (this.chaseCd > 0) this.chaseCd -= dt;
    if (this.chaser && this.chaseCd <= 0) {
      this.chaseLeft -= dt;
      const m = this.chaser.object;
      const cdx = p.x - m.position.x, cdz = p.z - m.position.z;
      const dist = Math.hypot(cdx, cdz);
      if (dist > 0.001) {
        m.position.x += (cdx / dist) * CHASE_SPEED * dt;
        m.position.z += (cdz / dist) * CHASE_SPEED * dt;
        m.rotation.y = Math.atan2(cdx, cdz);
      }
      if (dist < CATCH_R) {
        this.timeLeft = Math.max(0, this.timeLeft - CATCH_COST);
        this.game.hud.toast('CAUGHT BY A DREAMER', `-${CATCH_COST} s - they chase you no more`);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/alert_001.ogg', { volume: 0.55, position: m.position });
        this.dropChaser(); this.chaseCd = 6;
        if (this.timeLeft <= 0) { this.endRun(false); return; }
      } else if (this.chaseLeft <= 0) {
        this.dropChaser();
      } else {
        try { this.chaser.update(dt); } catch { /* model not ready yet */ }
        try { this.chaser.locomote(CHASE_SPEED); } catch { /* not ready */ }
      }
    }
    // Chaser should not keep running when on cooldown / dropped.
    this.wakeHintCd = Math.max(0, this.wakeHintCd - dt);
  }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      running: this.running,
      doors: this.doors.length,
      delivered: this.idx,
      timeLeft: Math.max(0, Math.round(this.timeLeft)),
      earned: this.earned,
      chasing: !!this.chaser,
      hours: this.inHours(),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.dropChaser();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.startRing.remove();
    for (const h of [...this.doorRings, ...this.doorBeams, ...this.doorOrbs, ...this.doorBoxes]) h.remove();
    this.hud?.remove();
    delete (this.game as any).dreamParcelRun;
  }
}
