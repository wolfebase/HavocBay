/**
 * S1285 Blimp Shadow Tag - outrun the shadow, tag the crew.
 * The feed blimp (src/world/Blimp.ts) has no public position API, so its
 * shadow is read 1 Hz from its debug() orbit (x/z, 420 m circle at 140 m)
 * and interpolated between ticks; without it a scripted circle at y 140 m
 * around (0, 0) is used. 09:00-17:00, on foot, from the centre apron at
 * (0, 0): a 5-minute round drops ONE dark ring decal where the shadow
 * lands. 3 crew peds run inside it and a decoy feints outside it. Stand
 * in the ring and hold 1.5 s on a crew ped to tag: PAY.petty, double
 * inside the ring centre. The shadow drifts 6 m/s; gusts every 20 s
 * swing its bearing and a tag landed while it leaves costs 10 s.
 * 3 tags banks PAY.big. One ring handle, at most 4 peds, one blip.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const OPEN_H = 9, CLOSE_H = 17;
const DURATION = 300;
const HOLD_S = 1.5;
const RING_R = 14;          // ring radius (m) - inst ring base radius is 1
const CENTRE_R = 5;          // double-pay radius from the shadow centre
const SHADOW_SPEED = 6;     // m/s drift during a round
const GUST_PERIOD = 20;     // s between bearing swings
const GUST_WINDOW = 3;      // s after a gust when a tag costs 10 s
const GUST_COST = 10;
const CREW_COUNT = 3;
const CREW_SPEED = 4.2;
const DECOY_SPEED = 5.2;
const FAR = 600;            // camera beyond this from the ring: near-no work
const START_R = 6;          // start-offer radius at the apron (0, 0)
const COOLDOWN = 20;
const BLIMP_R = 420, BLIMP_ALT = 140, BLIMP_SPEED = 14;

interface Ped {
  model: CharacterModel;
  x: number; z: number; y: number;
  tx: number; tz: number;      // current wander target
  wait: number;                // re-pick target countdown
  tagged: boolean;
  decoy: boolean;
  dash: number;               // decoy feint countdown (s)
}

export class BlimpShadowTag implements System {
  static anchor = { x: 0, z: 0, r: 500 };

  private group = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: 0, z: 0, color: '#3cdc5a', size: 9 };

  private active = false;
  private timeLeft = 0;
  private tags = 0;
  private wins = 0;
  private cooldown = 0;
  private disposed = false;

  // Shadow (preview follows the blimp; a round drifts on its own bearing).
  private sx = 0; private sz = 0; private sy = 0.08;
  private bearing = 0;
  private gustT = 0;          // time since the last gust
  private gustWindow = 0;     // s remaining of the post-gust penalty window
  private previewVx = 0; private previewVz = 0;
  private prevBx = 0; private prevBz = 0; private havePrevBlimp = false;

  private peds: Ped[] = [];
  private acc = 0;            // 1 Hz tick accumulator

  constructor(private game: Game) {
    (game as any).blimpShadowTag = this;
    this.group.name = 'blimp-shadow-tag';
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: 0, y: 0.08, z: 0, scale: RING_R, color: 0x1a2028, owner: this.group, visible: false });
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false, 'Run over'); });
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.ring.visible,
      tags: this.tags, timeLeft: this.active ? Math.ceil(this.timeLeft) : 0,
      shadowX: +this.sx.toFixed(1), shadowZ: +this.sz.toFixed(1), shadowY: BLIMP_ALT,
      hoursOpen: this.hoursOpen(), wins: this.wins, peds: this.peds.length,
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private addHeat(h: number) { try { this.game.wanted?.addHeat?.(h); } catch { /* optional */ } }
  private sound(file: string) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: 0.5 }); } catch { /* optional */ }
  }

  /** 1 Hz: refresh the blimp shadow cache (or scripted circle) and gusts. */
  private tick1Hz() {
    if (!this.active) {
      let bx = Math.cos((this.game.time * BLIMP_SPEED) / BLIMP_R) * BLIMP_R;
      let bz = Math.sin((this.game.time * BLIMP_SPEED) / BLIMP_R) * BLIMP_R;
      try {
        const d = this.game.feature<{ debug(): { x?: number; z?: number } }>('Blimp')?.debug()
          ?? (this.game as any).blimp?.debug?.();
        if (d && typeof d.x === 'number' && typeof d.z === 'number' && Number.isFinite(d.x) && Number.isFinite(d.z)) {
          bx = d.x; bz = d.z;
        }
      } catch { /* scripted circle stays */ }
      if (this.havePrevBlimp) {
        this.previewVx = bx - this.prevBx; this.previewVz = bz - this.prevBz;
      } else {
        this.havePrevBlimp = true;
      }
      this.prevBx = bx; this.prevBz = bz;
      this.sx = bx; this.sz = bz;
      this.sy = this.groundY(bx, bz) + 0.08;
    }
    if (this.active) {
      this.gustT += 1;
      if (this.gustT >= GUST_PERIOD) {
        this.gustT = 0;
        this.gustWindow = GUST_WINDOW;
        const swing = (0.6 + Math.random() * 0.9) * (Math.random() < 0.5 ? -1 : 1);
        this.bearing += swing;
        this.game.hud.toast('GUST!', 'The shadow veers - a tag as it leaves costs 10 s');
      }
      this.sy = this.groundY(this.sx, this.sz) + 0.08;
    }
  }

  private start() {
    if (this.active || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('SHADOW TAG CLOSED', `Rounds run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const p = this.game.player.position;
    this.bearing = Math.random() * Math.PI * 2;
    this.sx = p.x + Math.cos(this.bearing) * 12;
    this.sz = p.z + Math.sin(this.bearing) * 12;
    this.sy = this.groundY(this.sx, this.sz) + 0.08;
    this.active = true; this.timeLeft = DURATION; this.tags = 0;
    this.gustT = 0; this.gustWindow = 0;
    this.ring.setVisible(true);
    this.ring.setColor(0xffd23f);
    this.spawnPeds();
    this.game.bus.emit('mission', { kind: 'start', id: 'blimp-shadow-tag', text: 'Tag 3 crew inside the blimp shadow' });
    this.game.hud.toast('SHADOW TAG!', `Tag 3 crew in the ring - 3 tags banks ${PAY.big} dollars`);
    this.sound('bong_001.ogg');
  }

  private spawnPeds() {
    this.clearPeds();
    for (let i = 0; i < CREW_COUNT + 1; i++) {
      const decoy = i === CREW_COUNT;
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
      const a = (i / (CREW_COUNT + 1)) * Math.PI * 2 + 0.4;
      const r = decoy ? RING_R + 7 : 4 + i * 3;
      const ped: Ped = {
        model: m, x: this.sx + Math.cos(a) * r, z: this.sz + Math.sin(a) * r,
        y: 0, tx: 0, tz: 0, wait: 0, tagged: false, decoy, dash: 2 + i,
      };
      ped.y = this.groundY(ped.x, ped.z);
      ped.tx = ped.x; ped.tz = ped.z;
      m.object.position.set(ped.x, ped.y, ped.z);
      m.object.rotation.y = Math.random() * Math.PI * 2;
      m.whenReady.then(() => { if (!this.disposed) m.play('run', 0); }).catch(() => {});
      this.group.add(m.object);
      this.peds.push(ped);
    }
  }

  private clearPeds() {
    for (const ped of this.peds) this.group.remove(ped.model.object);
    this.peds.length = 0;
  }

  private retarget(ped: Ped) {
    ped.wait = 2 + Math.random() * 2.5;
    if (ped.decoy) {
      // Feint: dash toward the ring edge, then swing back out - never inside.
      const a = Math.atan2(ped.z - this.sz, ped.x - this.sx) + (Math.random() - 0.5) * 1.6;
      const r = RING_R + 4 + Math.random() * 5;
      ped.tx = this.sx + Math.cos(a) * r;
      ped.tz = this.sz + Math.sin(a) * r;
    } else {
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * (RING_R - 2);
      ped.tx = this.sx + Math.cos(a) * r;
      ped.tz = this.sz + Math.sin(a) * r;
    }
  }

  private updatePeds(dt: number, dsx = 0, dsz = 0) {
    for (const ped of this.peds) {
      if (ped.tagged) continue;
      ped.x += dsx; ped.z += dsz; ped.tx += dsx; ped.tz += dsz; // ride the drifting shadow
      ped.wait -= dt;
      const dx = ped.tx - ped.x, dz = ped.tz - ped.z;
      const d2 = dx * dx + dz * dz;
      if (ped.wait <= 0 || d2 < 1) this.retarget(ped);
      const step = (ped.decoy ? DECOY_SPEED : CREW_SPEED) * dt;
      const d = Math.sqrt(d2);
      if (d > 0.01) {
        const move = Math.min(step, d);
        ped.x += (dx / d) * move;
        ped.z += (dz / d) * move;
        ped.model.object.rotation.y = Math.atan2(dx, dz);
      }
      if (ped.decoy) {
        // Keep the decoy honest: never let a wander target pull it inside.
        const cx = ped.x - this.sx, cz = ped.z - this.sz;
        const cd = Math.hypot(cx, cz);
        if (cd < RING_R + 2.5 && cd > 0.01) {
          ped.x = this.sx + (cx / cd) * (RING_R + 2.5);
          ped.z = this.sz + (cz / cd) * (RING_R + 2.5);
        }
      }
      ped.model.object.position.set(ped.x, this.groundY(ped.x, ped.z), ped.z);
      ped.model.update(dt);
    }
  }

  private tagCrew(ped: Ped) {
    if (!this.active || ped.tagged || ped.decoy) return;
    const p = this.game.player.position;
    const centre = Math.hypot(p.x - this.sx, p.z - this.sz) <= CENTRE_R;
    const double = centre;
    const pay = double ? PAY.petty * 2 : PAY.petty;
    const gustTag = this.gustWindow > 0;
    if (gustTag) this.timeLeft = Math.max(0, this.timeLeft - GUST_COST);
    ped.tagged = true;
    ped.model.object.visible = false;
    this.tags++;
    this.game.bus.emit('cash', { amount: pay, reason: 'blimp shadow crew tag' });
    this.game.bus.emit('crime', { kind: 'blimp-shadow-tag', heat: 15, position: this.game.player.position.clone() });
    this.addHeat(10);
    this.game.hud.toast(`CREW TAGGED ${this.tags}/${CREW_COUNT}`, `${gustTag ? `Shadow leaving! -${GUST_COST} s. ` : ''}${double ? `Centre hit - double: +${pay} dollars` : `+${pay} dollars`}`);
    this.sound('success_001.ogg');
    if (this.tags >= CREW_COUNT) this.finish(true);
  }

  private tagDecoy(ped: Ped) {
    if (!this.active || ped.tagged) return;
    ped.dash = 0; // feint away right now
    this.retarget(ped);
    this.game.hud.toast('DECOY!', 'Not real crew - that ped runs outside the shadow');
    this.addHeat(5);
    this.sound('error_001.ogg');
  }

  private finish(ok: boolean, why = '') {
    if (!this.active) return;
    this.active = false;
    this.clearPeds();
    this.ring.setVisible(false);
    this.cooldown = COOLDOWN;
    if (ok) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'blimp shadow tag complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'blimp-shadow-tag' });
      this.game.hud.toast('SHADOW SWEEP!', `All 3 crew tagged - bonus +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'blimp-shadow-tag' });
      this.game.hud.toast('SHADOW TAG FAILED', why || `Out of time - ${this.tags}/${CREW_COUNT} tagged`);
    }
    this.setHud('');
  }

  private updateIdle(dt: number) {
    // Preview: drift smoothly along the last 1 Hz blimp sample.
    this.sx += this.previewVx * dt;
    this.sz += this.previewVz * dt;
    this.ring.set(this.sx, this.sy, this.sz, RING_R);
    this.ring.setColor(0x1a2028);
    this.ring.setVisible(this.hoursOpen());
    const open = this.hoursOpen();
    const p = this.game.player.position;
    this.setHud(open
      ? (this.cooldown > 0 ? `SHADOW TAG - next round in ${Math.ceil(this.cooldown)}s` : `SHADOW TAG - at the apron: tag 3 crew in the blimp shadow, bank ${PAY.big} dollars`)
      : `SHADOW TAG ${OPEN_H}:00-${CLOSE_H}:00`);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && !this.game.dead
      && Math.hypot(p.x - 0, p.z - 0) < START_R) {
      inter.offer({
        id: 'blimp-shadow-tag-start', x: 0, y: 1, z: 0, r: START_R, priority: 5,
        label: open
          ? (this.cooldown > 0 ? `Shadow tag - next round in ${Math.ceil(this.cooldown)}s` : `Start shadow tag - 3 crew, ${PAY.big} dollars`)
          : `Shadow tag ${OPEN_H}:00-${CLOSE_H}:00`,
        act: () => this.start(),
      });
    }
  }

  private updateActive(dt: number) {
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
    if (this.gustWindow > 0) this.gustWindow -= dt;
    const osx = this.sx, osz = this.sz;
    this.sx += Math.cos(this.bearing) * SHADOW_SPEED * dt;
    this.sz += Math.sin(this.bearing) * SHADOW_SPEED * dt;
    const dsx = this.sx - osx, dsz = this.sz - osz;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - this.sx, cam.z - this.sz) > FAR;
    this.ring.set(this.sx, this.sy, this.sz, RING_R);
    this.ring.setColor(this.gustWindow > 0 ? 0xff5544 : 0xffd23f);
    this.ring.setVisible(true);
    if (camFar) { // shadow still drifts hands-free; peds ride along, no anim/offers far away
      for (const ped of this.peds) { if (!ped.tagged) { ped.x += dsx; ped.z += dsz; ped.tx += dsx; ped.tz += dsz; } }
      return;
    }
    const p = this.game.player.position;
    this.updatePeds(dt, dsx, dsz);
    // One blip: the nearest untagged real crew ped.
    let best: Ped | null = null;
    let bestD = Infinity;
    for (const ped of this.peds) {
      if (ped.tagged || ped.decoy) continue;
      const d = (ped.x - p.x) ** 2 + (ped.z - p.z) ** 2;
      if (d < bestD) { bestD = d; best = ped; }
    }
    if (best) {
      this.blip.x = best.x; this.blip.z = best.z;
      this.game.frameBlips.push(this.blip);
    }
    const inRing = Math.hypot(p.x - this.sx, p.z - this.sz) <= RING_R;
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && !this.game.dead) {
      for (const ped of this.peds) {
        if (ped.tagged) continue;
        if (ped.decoy) {
          if (Math.hypot(p.x - ped.x, p.z - ped.z) < 3.5) {
            inter.offer({
              id: 'blimp-shadow-tag-decoy', x: ped.x, y: 1, z: ped.z, r: 3.5, priority: 6, hold: HOLD_S,
              label: 'Hold to tag crew', act: () => this.tagDecoy(ped),
            });
          }
          continue;
        }
        if (!inRing) continue;
        const centre = Math.hypot(p.x - this.sx, p.z - this.sz) <= CENTRE_R;
        const pay = centre ? PAY.petty * 2 : PAY.petty;
        inter.offer({
          id: `blimp-shadow-tag-${this.peds.indexOf(ped)}`, x: ped.x, y: 1, z: ped.z, r: 4, priority: 8, hold: HOLD_S,
          label: `Hold to tag crew - ${pay} dollars${centre ? ' (centre double!)' : ''}${this.gustWindow > 0 ? ' (shadow leaving: -10 s)' : ''}`,
          act: () => this.tagCrew(ped),
        });
      }
    }
    this.setHud(`SHADOW TAG - ${this.tags}/${CREW_COUNT} tagged - ${Math.ceil(this.timeLeft)}s${this.gustWindow > 0 ? ' - GUST: tag costs 10 s' : ''}${inRing ? '' : ' - get inside the shadow ring'}`);
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.game.dead) {
      if (this.active) this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    // 1 Hz tick: blimp shadow cache + gusts.
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick1Hz(); }
    if (this.active) {
      this.updateActive(dt);
      return;
    }
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - 0, cam.z - 0) > FAR) {
      this.ring.setVisible(false);
      this.setHud('');
      return;
    }
    this.updateIdle(dt);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearPeds();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).blimpShadowTag;
  }
}
