/**
 * S1825 Heat Handshake - shake the heat off your hands.
 * The fun is heat transfer: shaking a ped's hand moves 10 heat onto them
 * and they flee while your heat decays 4 per second. Shaking the same ped
 * twice adds 10 heat back and costs 10 s, so you keep meeting new hands.
 * 5 different hands at 0 stars banks PAY.gig. 12:00-19:00, on foot.
 * Stall on the pavement of street z=164 at (-100, 152), 12 m north of the
 * road; all dressing and ped homes stay north of z=153 so no prop reaches
 * a driving lane.
 * At most 8 local peds, plus city peds via game.pedestrians
 * when present; one offer, one blip, one ring + one orb batch.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -100, CZ = 152;
const OPEN_H = 12, CLOSE_H = 19;
const GOAL = 5, TRANSFER = 10, DECAY = 4, DOUBLE_COST = 10, FAR = 300;
const PED_COUNT = 8, REACH = 3.6;

interface Ped {
  model: CharacterModel;
  x: number; z: number;
  hx: number; hz: number;      // home spot
  tx: number; tz: number;      // wander target
  wait: number;
  fleeT: number;               // >0 fleeing
  fx: number; fz: number;      // flee direction
  speed: number;
}

export class HeatHandshake implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private ring: InstHandle;
  private orbs: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private peds: Ped[] = [];
  private disposed = false;

  private active = false;
  private count = 0;
  private penaltyT = 0;
  private wins = 0;
  private shakenLocal = new Set<number>();
  private shakenGlobal = new Set<object>();
  private acc = 0;       // 1 Hz tick
  private scanT = 0;     // 5 Hz ped scan
  private nearestLocal = -1;
  private nearestGlobal: { position: THREE.Vector3 } | null = null;
  private hasGlobal = false;

  constructor(private game: Game) {
    (game as any).heatHandshake = this;
    this.group.name = 'heat-handshake';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.5, color: 0xffd23f, owner: this.group });
    this.orbs = inst.batch('orb', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(0.16, 0.16, 0.16) });
    const m = new THREE.Matrix4();
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      m.makeTranslation(CX + Math.cos(a) * 3.5, 0.25, CZ + Math.sin(a) * 3.5);
      this.orbs.setMatrixAt(i, m);
    }
    this.spawnPeds();
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      count: this.count, goal: GOAL, penaltyT: Math.ceil(this.penaltyT),
      hoursOpen: this.hoursOpen(), wins: this.wins, peds: this.peds.length,
      heat: this.game.wanted?.heat ?? -1, stars: this.game.wanted?.level ?? -1,
    };
  }

  /** Start (or restart) a run. Safe to call with no arguments for the on-air test. */
  start() {
    if (this.disposed || this.active) return;
    if (!this.hoursOpen()) { this.game.hud.toast('HANDS CLOSED', `Shake hands ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    this.active = true; this.count = 0; this.penaltyT = 0;
    this.shakenLocal.clear(); this.shakenGlobal.clear();
    this.resetPedsHome();
    this.game.bus.emit('mission', { kind: 'start', id: 'heat-handshake', text: `Shake ${GOAL} different hands - shed the heat` });
    this.game.hud.toast('SHAKE THE HEAT OFF', `${GOAL} different hands, then hit 0 stars for ${PAY.gig} dollars`);
    this.sound('bong_001.ogg');
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.count = 0; this.penaltyT = 0;
    this.shakenLocal.clear(); this.shakenGlobal.clear();
    this.setHud('');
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
  private sound(file: string) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: 0.5 }); } catch { /* optional */ }
  }
  private addHeat(h: number) { try { this.game.wanted?.addHeat?.(h); } catch { /* optional */ } }

  private buildDressing() {
    props.add(this.group, 'stall', { x: CX, z: CZ, rotY: -Math.PI / 2, text: 'HANDS', color: 0xffc93d });
    props.add(this.group, 'neon', { x: CX - 1, y: 4.2, z: CZ - 2.2, rotY: -Math.PI / 2, text: 'HANDS', color: 0xffc93d });
    props.add(this.group, 'lamp', { x: CX + 3.5, z: CZ - 3.5 });
    props.add(this.group, 'crates', { x: CX + 4.5, z: CZ - 3.5, rotY: 0.3 });
    props.add(this.group, 'bench', { x: CX - 4, z: CZ - 4, rotY: Math.PI / 2 });
    props.add(this.group, 'cart', { x: CX - 3.5, z: CZ - 4.5, rotY: -0.4, color: 0xffc93d });
  }

  private spawnPeds() {
    this.clearPeds();
    for (let i = 0; i < PED_COUNT; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
      const hx = CX - 3 + (i % 4) * 2 + (i >= 4 ? 0.8 : 0);
      const hz = CZ - 5 + Math.floor(i / 4) * 3 + (i % 3) * 0.6;
      const ped: Ped = { model: m, x: hx, z: hz, hx, hz, tx: hx, tz: hz, wait: Math.random() * 2, fleeT: 0, fx: 0, fz: 0, speed: 1.1 };
      m.object.position.set(hx, this.groundY(hx, hz), hz);
      m.object.rotation.y = Math.random() * Math.PI * 2;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.peds.push(ped);
    }
  }
  private clearPeds() {
    for (const p of this.peds) this.group.remove(p.model.object);
    this.peds.length = 0;
  }
  private resetPedsHome() {
    for (const p of this.peds) {
      p.x = p.hx; p.z = p.hz; p.tx = p.hx; p.tz = p.hz; p.fleeT = 0; p.wait = 0;
      p.model.object.position.set(p.x, this.groundY(p.x, p.z), p.z);
      p.model.object.visible = true;
      p.model.whenReady.then(() => { if (!this.disposed) p.model.play('idle', 0); }).catch(() => {});
    }
  }

  /** 5 Hz scan (only called near the stall): nearest usable ped, local first, then city peds. */
  private scan() {
    this.nearestLocal = -1; this.nearestGlobal = null; this.hasGlobal = false;
    const p = this.game.player.position;
    let best = REACH * REACH;
    for (let i = 0; i < this.peds.length; i++) {
      const ped = this.peds[i];
      if (ped.fleeT > 0) continue;
      const d2 = (p.x - ped.x) ** 2 + (p.z - ped.z) ** 2;
      if (d2 < best) { best = d2; this.nearestLocal = i; }
    }
    if (this.nearestLocal >= 0) return;
    try {
      const list = (this.game as any).pedestrians?.peds as { position: THREE.Vector3; alive?: boolean }[] | undefined;
      if (Array.isArray(list)) {
        for (const q of list) {
          if (!q || q.alive === false || !q.position || this.shakenGlobal.has(q)) continue;
          const d2 = (p.x - q.position.x) ** 2 + (p.z - q.position.z) ** 2;
          if (d2 < best) { best = d2; this.nearestGlobal = q; this.hasGlobal = true; }
        }
      }
    } catch { /* city peds optional */ }
  }

  private shakeLocal(i: number) {
    const ped = this.peds[i]; if (!ped || this.penaltyT > 0) return;
    if (!this.active) this.start();
    if (!this.active) return;
    if (this.shakenLocal.has(i)) { this.doubleShake(); return; }
    this.shakenLocal.add(i);
    this.transferHeat();
    this.count++;
    // Flee away from the player, then wander home.
    const p = this.game.player.position;
    let dx = ped.x - p.x, dz = ped.z - p.z;
    const len = Math.hypot(dx, dz) || 1; dx /= len; dz /= len;
    ped.fx = dx; ped.fz = dz; ped.fleeT = 4; ped.speed = 4.6;
    ped.tx = ped.x + dx * 8; ped.tz = ped.z + dz * 8;
    this.game.hud.toast(`HAND SHAKEN ${this.count}/${GOAL}`, `10 heat moved onto them - they are running`);
    this.sound('success_001.ogg');
    this.checkWin();
  }

  private shakeGlobal() {
    const q = this.nearestGlobal; if (!q || this.penaltyT > 0) return;
    if (!this.active) this.start();
    if (!this.active) return;
    if (this.shakenGlobal.has(q)) { this.doubleShake(); return; }
    this.shakenGlobal.add(q);
    this.transferHeat();
    this.count++;
    try {
      (this.game as any).pedestrians?.scare?.(q.position, 6);
    } catch { /* city peds optional */ }
    this.game.hud.toast(`HAND SHAKEN ${this.count}/${GOAL}`, '10 heat moved onto them - they are running');
    this.sound('success_001.ogg');
    this.checkWin();
  }

  private transferHeat() {
    const w = this.game.wanted;
    if (w && w.heat > 0) this.addHeat(-Math.min(TRANSFER, w.heat));
  }

  private doubleShake() {
    this.penaltyT = DOUBLE_COST;
    this.addHeat(TRANSFER);
    this.game.hud.toast('DOUBLE SHAKE!', `Same hand twice: +${TRANSFER} heat, ${DOUBLE_COST} s locked out`);
    this.sound('error_001.ogg');
  }

  private checkWin() {
    if (!this.active || this.count < GOAL) return;
    const heat = this.game.wanted?.heat ?? 0;
    if (heat > 0) { this.game.hud.toast('FIVE HANDS DONE', `Now shed the last ${Math.round(heat)} heat`); return; }
    this.active = false; this.wins++;
    this.setHud('');
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'heat handshake' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'heat-handshake' });
    this.game.hud.toast('HEAT HANDSHAKEN!', `Clean hands - banked ${PAY.gig} dollars`);
    this.sound('bong_001.ogg');
  }

  private tick1Hz() {
    if (!this.active) return;
    if (this.penaltyT > 0) return;
    const w = this.game.wanted;
    if (w && w.heat > 0) this.addHeat(-Math.min(DECAY, w.heat));
    this.checkWin();
  }

  private updatePeds(dt: number) {
    for (const ped of this.peds) {
      if (ped.fleeT > 0) {
        ped.fleeT -= dt;
        const step = 4.6 * dt;
        ped.x += ped.fx * step; ped.z += ped.fz * step;
        // Stay on the sidewalk corner block: pull back toward home when far.
        if (Math.hypot(ped.x - ped.hx, ped.z - ped.hz) > 14) { ped.fleeT = 0; ped.tx = ped.hx; ped.tz = ped.hz; }
        ped.z = Math.min(ped.z, CZ + 1);
        ped.model.object.position.set(ped.x, this.groundY(ped.x, ped.z), ped.z);
        ped.model.object.rotation.y = Math.atan2(ped.fx, ped.fz);
        ped.model.locomote(4.6);
        ped.model.update(dt);
        continue;
      }
      ped.wait -= dt;
      const dx = ped.tx - ped.x, dz = ped.tz - ped.z;
      const d = Math.hypot(dx, dz);
      if (ped.wait <= 0 || d < 0.3) {
        ped.wait = 2 + Math.random() * 3;
        ped.tx = ped.hx + (Math.random() - 0.5) * 4;
        ped.tz = ped.hz + (Math.random() - 0.5) * 3.5;
      } else {
        const step = Math.min(ped.speed * dt, d);
        ped.x += (dx / d) * step; ped.z = Math.min(ped.z + (dz / d) * step, CZ + 1);
        ped.model.object.rotation.y = Math.atan2(dx, dz);
        ped.model.locomote(ped.speed);
      }
      ped.model.object.position.set(ped.x, this.groundY(ped.x, ped.z), ped.z);
      ped.model.update(dt);
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    if (this.penaltyT > 0) this.penaltyT -= dt;
    if (this.game.dead) { if (this.active) this.stop(); this.setHud(''); return; }
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > FAR * FAR;
    this.group.visible = !camFar;
    if (camFar) { this.setHud(''); return; }
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick1Hz(); }
    const open = this.hoursOpen();
    this.ring.setColor(this.active ? 0x3cdc5a : 0xffd23f);
    if (open && this.active) this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const playerNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 20 * 20;
    if (playerNear && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) this.updatePeds(dt);
    else if (playerNear) { /* peds stay put when the camera is far */ }
    if (!open || this.game.player.vehicle || this.game.dead) {
      if (!this.active) this.setHud(open ? '' : `HANDS ${OPEN_H}:00-${CLOSE_H}:00`);
      else this.setHud(`HANDS ${this.count}/${GOAL} - ${Math.round(this.game.wanted?.heat ?? 0)} heat left`);
      return;
    }
    if (playerNear) {
      this.scanT += dt;
      if (this.scanT >= 0.2) { this.scanT = 0; this.scan(); }
      const inter = (this.game as any).interact;
      if (inter) {
        if (this.nearestLocal >= 0) {
          const i = this.nearestLocal;
          const label = this.shakenLocal.has(i) ? 'Shake the same hand again - risky!'
            : this.active ? `Shake hands - ${this.count}/${GOAL}` : `Start - shake ${GOAL} different hands`;
          inter.offer({
            id: 'heat-handshake', x: this.peds[i].x, y: 1, z: this.peds[i].z, r: REACH + 1, priority: 6,
            label: this.penaltyT > 0 ? `Double-shake lockout - ${Math.ceil(this.penaltyT)} s` : label,
            act: () => this.shakeLocal(i),
          });
        } else if (this.hasGlobal && this.nearestGlobal) {
          const q = this.nearestGlobal;
          inter.offer({
            id: 'heat-handshake', x: q.position.x, y: 1, z: q.position.z, r: REACH + 1, priority: 6,
            label: this.penaltyT > 0 ? `Double-shake lockout - ${Math.ceil(this.penaltyT)} s` : (this.active ? `Shake hands - ${this.count}/${GOAL}` : `Start - shake ${GOAL} different hands`),
            act: () => this.shakeGlobal(),
          });
        }
      }
    }
    if (this.active) {
      const heat = this.game.wanted?.heat ?? 0;
      this.setHud(this.penaltyT > 0
        ? `HANDS ${this.count}/${GOAL} - LOCKOUT ${Math.ceil(this.penaltyT)} s - ${Math.round(heat)} heat`
        : `HANDS ${this.count}/${GOAL} - heat ${Math.round(heat)} - ${heat > 0 ? 'shake on, heat drains 4/s' : 'clean!'}`);
    } else if (playerNear) {
      this.setHud(`HANDS - shake ${GOAL} different hands, bank ${PAY.gig} dollars`);
    } else this.setHud('');
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearPeds();
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    this.orbs.dispose();
    this.hud?.remove();
    delete (this.game as any).heatHandshake;
  }
}
