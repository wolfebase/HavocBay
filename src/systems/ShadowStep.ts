import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { los } from '../ai/Cover';

/**
 * Shadow Step - move only in the dark. Lamp pools light the plaza, but three
 * shadows sweep it on a slow sine. Step onto each blipped pad only while a
 * shadow covers you: guards (and the 1 Hz light check) only catch you in the
 * light. Five pads, four minutes, on foot, 20:00-02:00.
 */
const CX = 1100, CZ = -140, NEAR = 300, RUN_T = 240, LIGHT_R = 9, SHADOW_R = 6;
const PADS: { x: number; z: number }[] = [
  { x: CX - 30, z: CZ }, { x: CX - 15, z: CZ }, { x: CX, z: CZ }, { x: CX + 15, z: CZ }, { x: CX + 30, z: CZ },
];
const LAMPS: { x: number; z: number }[] = [
  { x: CX - 25, z: CZ - 1 }, { x: CX - 10, z: CZ - 1 }, { x: CX + 5, z: CZ - 1 }, { x: CX + 20, z: CZ - 1 },
];
const _eye = new THREE.Vector3(), _you = new THREE.Vector3();

interface Guard { model: CharacterModel; x: number; z: number; dir: number; speed: number; phase: number }

export class ShadowStep implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private pads: InstHandle[] = [];
  private shadows: InstHandle[] = [];
  private guards: Guard[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private run: { idx: number; left: number; progress: number; catchCd: number } | null = null;
  private done: boolean[] = [false, false, false, false, false];
  private acc = 0;
  private inShadow = false;
  private lit = false;

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0;
  }

  constructor(private game: Game) {
    (game as any).shadowStep = this;
    this.group.name = 'shadow-step';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9be8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 2; }

  private build() {
    props.add(this.group, 'neon', { x: CX, y: this.ground(CX, CZ - 5) + 4.2, z: CZ - 5, text: 'SHADOW', color: 0x35e0ff });
    props.add(this.group, 'stall', { x: CX - 33, y: this.ground(CX - 33, CZ - 3), z: CZ - 3, rotY: Math.PI, text: 'SHADOW', color: 0x35e0ff });
    for (const l of LAMPS) props.add(this.group, 'floodlight', { x: l.x, y: this.ground(l.x, CZ - 7), z: CZ - 7, rotY: Math.PI, color: 0xf0b01c });
    for (const p of PADS) this.pads.push(inst.add('ring', { x: p.x, y: this.ground(p.x, p.z) + 0.06, z: p.z, scale: 2.4, color: 0x445566, owner: this.group }));
    for (let i = 0; i < 3; i++) this.shadows.push(inst.add('shadow', { x: CX, y: this.ground(CX, CZ) + 0.04, z: CZ, scale: SHADOW_R, color: 0x05060a, owner: this.group }));
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('police', i % 2 === 1, () => 0.3 + i * 0.13));
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.guards.push({ model: m, x: CX - 29 + i * 16, z: CZ + (i % 2 ? 2 : -2), dir: i % 2 ? -1 : 1, speed: 1.4 + (i % 2) * 0.3, phase: i * 1.7 });
    }
  }

  start() {
    if (this.disposed || this.run) return;
    if (!this.isOpen()) { this.game.hud.toast('SHADOW STEP CLOSED', 'Opens 20:00 - 02:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT ONLY', 'Shadow Step needs your feet'); return; }
    this.run = { idx: 0, left: RUN_T, progress: 0, catchCd: 0 };
    this.done = [false, false, false, false, false];
    this.game.bus.emit('mission', { kind: 'start', id: 'shadow-step', text: 'Shadow Step: 5 pads, stay in the dark' });
    this.game.hud.toast('SHADOW STEP', 'Step pad to pad - only in shadow');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.ground(CX, CZ) + 1, CZ) });
    this.refreshPads();
  }

  stop() {
    if (!this.run) return;
    this.run = null;
    this.setHud('');
    this.refreshPads();
  }

  busy(): boolean { return this.run !== null; }

  private refreshPads() {
    for (let i = 0; i < this.pads.length; i++) {
      const h = this.pads[i];
      if (!h) continue;
      h.set(PADS[i].x, this.ground(PADS[i].x, PADS[i].z) + 0.06, PADS[i].z, this.run && this.run.idx === i ? 3 : 2.4);
      h.setColor(this.done[i] ? 0x3cdc5a : this.run && this.run.idx === i ? 0x35e0ff : 0x445566);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private addHeat(h: number) {
    const w = (this.game as any).wanted;
    if (w && typeof w.addHeat === 'function') { try { w.addHeat(h); } catch { /* heat optional */ } }
  }

  private shadowPos(i: number, t: number, out: { x: number; z: number }) {
    out.x = CX + Math.sin(t * 0.33 + i * 2.1) * 38;
    out.z = CZ + Math.sin(t * 0.21 + i * 1.3) * 2;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const t = this.game.time;
    const sp = { x: 0, z: 0 };
    for (let i = 0; i < this.shadows.length; i++) {
      this.shadowPos(i, t, sp);
      this.shadows[i].set(sp.x, this.ground(sp.x, sp.z) + 0.04, sp.z, SHADOW_R);
    }
    const open = this.isOpen();
    // Guards patrol the strip, idle when the plaza is closed.
    for (const g of this.guards) {
      if (open || this.run) {
        g.x += g.dir * g.speed * d;
        if (g.x < CX - 37) g.dir = 1; else if (g.x > CX + 37) g.dir = -1;
        g.z = CZ + Math.sin(t * 0.5 + g.phase) * 2.5;
        g.model.object.position.set(g.x, this.ground(g.x, g.z), g.z);
        g.model.object.rotation.y = g.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
        g.model.locomote(g.speed);
      } else {
        g.model.object.position.set(g.x, this.ground(g.x, g.z), g.z);
        g.model.object.rotation.y = Math.sin(t * 0.3 + g.phase) * 0.8;
        g.model.locomote(0);
      }
      g.model.update(d);
    }
    const p = this.game.player.position;
    if (this.run) {
      if (this.game.player.vehicle) { this.stop(); this.game.hud.toast('RUN ENDED', 'You jumped in a vehicle'); return; }
      this.run.left -= d;
      this.run.catchCd = Math.max(0, this.run.catchCd - d);
      if (this.run.left <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'shadow-step' });
        this.game.hud.toast('TIME UP', `${this.run.idx}/5 pads - try again`);
        this.stop();
        return;
      }
      const target = PADS[this.run.idx];
      this.blip.x = target.x; this.blip.z = target.z;
      this.game.frameBlips.push(this.blip);
      this.acc += d;
      if (this.acc >= 1) { this.acc = 0; this.lightCheck(); }
      if (!this.run) return;
      const onPad = (p.x - target.x) ** 2 + (p.z - target.z) ** 2 < 6.25;
      this.setHud(`SHADOW STEP ${this.run.idx}/5 - ${Math.ceil(this.run.left)}s - ${this.lit ? (this.inShadow ? 'HIDDEN IN SHADOW' : 'IN THE LIGHT!') : 'IN DARKNESS'}${onPad ? ' - HOLD...' : ''}`);
      if (this.run.idx === this.pads.length) return;
    } else {
      this.setHud('');
      if (open && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'shadow-step-start', x: CX, y: this.ground(CX, CZ) + 1, z: CZ, r: 6, priority: 4,
          label: `Start Shadow Step - ${PAY.job} dollars per pad`,
          act: () => this.start(),
        });
      }
    }
  }

  private lightCheck() {
    if (!this.run) return;
    const p = this.game.player.position;
    this.lit = false;
    for (const l of LAMPS) if ((p.x - l.x) ** 2 + (p.z - l.z) ** 2 < LIGHT_R * LIGHT_R) { this.lit = true; break; }
    this.inShadow = false;
    const sp = { x: 0, z: 0 };
    for (let i = 0; i < 3; i++) {
      this.shadowPos(i, this.game.time, sp);
      if ((p.x - sp.x) ** 2 + (p.z - sp.z) ** 2 < SHADOW_R * SHADOW_R) { this.inShadow = true; break; }
    }
    const target = PADS[this.run.idx];
    const onPad = (p.x - target.x) ** 2 + (p.z - target.z) ** 2 < 6.25;
    if (onPad && !this.lit && this.inShadow) {
      this.run.progress++;
      if (this.run.progress >= 2) {
        this.run.progress = 0;
        this.done[this.run.idx] = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'shadow step pad' });
        this.game.hud.toast('PAD IN SHADOW', `+${PAY.job} dollars`);
        this.run.idx++;
        this.refreshPads();
        if (this.run.idx >= PADS.length) {
          this.game.bus.emit('cash', { amount: PAY.gig, reason: 'shadow step - all five pads' });
          this.game.bus.emit('mission', { kind: 'pass', id: 'shadow-step' });
          this.game.hud.toast('ALL FIVE IN THE DARK', `+${PAY.gig} dollars bonus`);
          this.stop();
        }
      }
      return;
    }
    this.run.progress = 0;
    let seen = false;
    if (this.lit && !this.inShadow) {
      for (const g of this.guards) {
        const gdx = p.x - g.x, gdz = p.z - g.z;
        if (gdx * gdx + gdz * gdz > 196) continue;
        const yaw = g.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
        const off = Math.atan2(gdx, gdz) - yaw;
        if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < 0.7 &&
            los(this.game, _eye.set(g.x, 1.6, g.z), _you.set(p.x, p.y + 0.6, p.z))) { seen = true; break; }
      }
      if (this.run.catchCd <= 0) {
        this.run.catchCd = 3;
        this.run.left = Math.max(1, this.run.left - 10);
        this.addHeat(15);
        this.game.hud.toast(seen ? 'GUARD SAW YOU' : 'CAUGHT IN THE LIGHT', '-10 seconds, +15 heat');
      }
    }
  }

  debug() {
    return {
      active: this.run !== null, visible: this.group.visible,
      open: this.isOpen(), pads: this.run?.idx ?? 0, timeLeft: Math.ceil(this.run?.left ?? 0),
      lit: this.lit, inShadow: this.inShadow, guards: this.guards.length,
    };
  }

  dispose() {
    this.disposed = true;
    this.run = null;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const h of this.pads) h.remove();
    for (const h of this.shadows) h.remove();
    this.pads.length = 0; this.shadows.length = 0; this.guards.length = 0;
    delete (this.game as any).shadowStep;
  }
}
