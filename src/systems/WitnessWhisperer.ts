import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// S670 - Witness Whisperer. Extends game.witnesses (never rebuilds it) and
// game.wanted: a witness flagged by the last crime can be whispered to on a
// hold-to-work 2 s offer before their call timer runs out. Success cancels
// the whole crime group and pays PAY.petty; a cop ped within 12 m (or a
// failed roll) raises heat by half a star. Masked players (game.wardrobeMasks)
// roll at +25%. A hub shift at (-41,-41) spawns 4 pooled witness peds to
// chase in 3 minutes; finishing pays PAY.job. One blip, one ring batch, one
// ped pool of at most 4 shift targets; idle when no witnesses are flagged.
const HUB = { x: -41, z: -41 };
const NEAR = 300;
const RANGE = 4;
const WALK_R = 6;
const COP_RANGE = 12;
const SHIFT_S = 180;
const SHIFT_GOAL = 4;
const HOLD_S = 2;
const BASE_CHANCE = 0.7;
const MASK_BONUS = 0.25;

interface WitnessLike {
  ped: { position: THREE.Vector3; alive: boolean };
  t: number;
  group: number;
  pending: number;
  district?: string;
}

interface Target {
  model: CharacterModel;
  x: number; z: number;
  alive: boolean;
  leaving: boolean;
  leaveT: number;
  seed: number;
}

export class WitnessWhisperer implements System {
  static anchor = { x: HUB.x, z: HUB.z, r: 90 };
  private group = new THREE.Group();
  private rings: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: HUB.x, z: HUB.z, color: '#ffd23f', size: 12 };
  private shiftLeft = 0;
  private done = 0;
  private targets: Target[] = [];
  private offered = false;
  private bribes = 0;
  private shifts = 0;
  private failed = 0;
  private talked = false;
  private cd = new Map<string, number>();
  private disposed = false;
  private m4 = new THREE.Matrix4();
  private tmpColor = new THREE.Color();
  private tmpV = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).witnessWhisperer = this;
    this.group.name = 'witness-whisperer';
    this.game.gfx.scene.add(this.group);
    this.rings = inst.batch('ring', SHIFT_GOAL + 1, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2) });
    this.rings.count = 0;
    this.rings.visible = false;
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.shiftLeft > 0) this.endShift(false, 'You went down'); });
  }

  debug() {
    return {
      active: this.shiftLeft > 0 || this.witnessList().length > 0,
      visible: this.offered || this.rings.visible,
      witnesses: this.witnessList().length,
      shift: this.shiftLeft > 0,
      done: this.done,
      goal: SHIFT_GOAL,
      left: Math.ceil(Math.max(0, this.shiftLeft)),
      targets: this.targets.filter((t) => t.alive).length,
      bribes: this.bribes,
      shifts: this.shifts,
      failed: this.failed,
      masked: this.masked(),
    };
  }

  busy(): boolean { return this.shiftLeft > 0; }

  private get shifting(): boolean { return this.shiftLeft > 0; }

  private witnessList(): WitnessLike[] {
    const list = (this.game as any).witnesses?.witnesses;
    return Array.isArray(list) ? (list as WitnessLike[]) : [];
  }

  private masked(): boolean {
    const wm = (this.game as any).wardrobeMasks;
    if (wm) {
      if (typeof wm.isMasked === 'function') return !!wm.isMasked();
      if (typeof wm.masked === 'boolean') return wm.masked;
      if (typeof wm.masked === 'function') return !!wm.masked();
      if (typeof wm.wearing === 'boolean') return wm.wearing;
    }
    const w = (this.game as any).wardrobe;
    if (w) {
      const d = w.disguise;
      if (typeof d === 'function') return !!d();
      if (typeof d === 'number') return d > 0;
      if (typeof d === 'boolean') return d;
    }
    return false;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private copNear(x: number, z: number): boolean {
    const cops: any[] = (this.game as any).footCops?.cops ?? [];
    for (let i = 0; i < cops.length; i++) {
      const c = cops[i];
      if (!c || c.alive === false || !c.position) continue;
      const dx = c.position.x - x, dz = c.position.z - z;
      if (dx * dx + dz * dz <= COP_RANGE * COP_RANGE) return true;
    }
    return false;
  }

  private onCd(key: string): boolean { return (this.cd.get(key) ?? 0) > this.game.time; }
  private setCd(key: string) { this.cd.set(key, this.game.time + 3); }

  private floater(text: string, x: number, y: number, z: number, color: string) {
    const f = (this.game as any).floaters;
    if (f && typeof f.spawn === 'function') {
      try { f.spawn(text, this.tmpV.set(x, y, z), color, 1); } catch { /* optional */ }
    }
  }

  private sound(x: number, z: number) {
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: this.tmpV.set(x, 1.2, z) });
  }

  // Send a bought-off real witness away from the player on foot.
  private walkOff(ped: any) {
    if (!ped || ped.alive === false) return;
    const pp = this.game.player.position;
    let dx = ped.position.x - pp.x, dz = ped.position.z - pp.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.01) { dx = 1; dz = 0; } else { dx /= d; dz /= d; }
    const tx = ped.position.x + dx * 18, tz = ped.position.z + dz * 18;
    const peds = (this.game as any).pedestrians;
    if (peds && typeof peds.goTo === 'function') {
      try {
        peds.goTo(ped, tx, tz, (q: any) => {
          if (q && peds.beh && typeof peds.beh.setAct === 'function') { try { peds.beh.setAct(q, 'stand', 3, null); } catch { /* keep walking */ } }
        }, 2.2);
        return;
      } catch { /* fall through */ }
    }
    ped.mode = 'direct'; ped.tx = tx; ped.tz = tz; ped.speedOv = 2.2;
    ped.state = 'walk'; ped.act = 'none'; ped.actT = 0; ped.clip = null; ped.arrive = null;
    ped.yaw = Math.atan2(dx, dz);
  }

  // Remove every witness of this crime group in place (Witnesses iterates
  // the same array) and walk them off.
  private silenceGroup(group: number): number {
    const list = this.witnessList();
    let n = 0;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].group !== group) continue;
      this.walkOff(list[i].ped);
      list.splice(i, 1);
      n++;
    }
    return n;
  }

  private bribeLine(x: number, z: number) {
    if (this.talked || this.disposed) return;
    this.talked = true;
    const d = (this.game as any).dialogue;
    if (!d || typeof d.play !== 'function') return;
    try {
      const p = d.play([{ who: 'Witness', text: 'Fine. You saw nothing. Quiet is worth something.' }]);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch { /* dialogue optional */ }
    void x; void z;
  }

  private rollSuccess(x: number, z: number): boolean {
    if (this.copNear(x, z)) return false;
    const chance = Math.min(0.95, BASE_CHANCE + (this.masked() ? MASK_BONUS : 0));
    return Math.random() < chance;
  }

  private bribeReal(w: WitnessLike) {
    if (this.disposed) return;
    const key = `g${w.group}`;
    if (this.onCd(key)) return;
    const live = this.witnessList().find((x) => x.group === w.group && x.ped === w.ped);
    if (!live || live.ped.alive === false || live.t <= 0) return;
    const pp = this.game.player.position;
    if ((live.ped.position.x - pp.x) ** 2 + (live.ped.position.z - pp.z) ** 2 > WALK_R * WALK_R) return;
    if (!this.rollSuccess(live.ped.position.x, live.ped.position.z)) {
      this.failed++;
      this.setCd(key);
      try { this.game.wanted.addHeat(50); } catch { /* wanted optional */ }
      this.game.hud.toast('WHISPER FAILED', 'Too many eyes nearby - half a star of heat');
      this.floater('HEAT!', live.ped.position.x, live.ped.position.y + 2.2, live.ped.position.z, '#ff4455');
      this.sound(live.ped.position.x, live.ped.position.z);
      return;
    }
    if (this.silenceGroup(w.group) <= 0) return;
    this.bribes++;
    this.cd.delete(key);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'witness whispered' });
    this.game.hud.toast('WITNESS WHISPERED', `Call cancelled - +${PAY.petty} dollars, no star`);
    this.floater('WHISPERED', live.ped.position.x, live.ped.position.y + 2.2, live.ped.position.z, '#ffd23f');
    this.sound(live.ped.position.x, live.ped.position.z);
    this.bribeLine(live.ped.position.x, live.ped.position.z);
    if (this.shifting) this.shiftProgress();
  }

  private bribeTarget(t: Target) {
    if (this.disposed || !t.alive || !this.shifting) return;
    const key = `t${this.targets.indexOf(t)}`;
    if (this.onCd(key)) return;
    const pp = this.game.player.position;
    if ((t.x - pp.x) ** 2 + (t.z - pp.z) ** 2 > WALK_R * WALK_R) return;
    if (!this.rollSuccess(t.x, t.z)) {
      this.failed++;
      this.setCd(key);
      try { this.game.wanted.addHeat(50); } catch { /* wanted optional */ }
      this.game.hud.toast('WHISPER FAILED', 'A cop is too close - half a star of heat');
      this.floater('HEAT!', t.x, 2.2, t.z, '#ff4455');
      this.sound(t.x, t.z);
      return;
    }
    t.alive = false; t.leaving = true; t.leaveT = 1.6;
    try { t.model.play('run', 0); } catch { /* not ready yet */ }
    this.bribes++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'witness whispered' });
    this.game.hud.toast('WITNESS WHISPERED', `+${PAY.petty} dollars - they walk away`);
    this.floater('WHISPERED', t.x, 2.2, t.z, '#ffd23f');
    this.sound(t.x, t.z);
    this.bribeLine(t.x, t.z);
    this.shiftProgress();
  }

  private shiftProgress() {
    if (!this.shifting) return;
    this.done++;
    if (this.done >= SHIFT_GOAL) this.endShift(true, 'All 4 witnesses whispered');
  }

  private startShift() {
    if (this.shifting || this.disposed) return;
    this.done = 0;
    this.shiftLeft = SHIFT_S;
    this.game.bus.emit('mission', { kind: 'start', id: 'witness-whisperer', text: 'Whisper 4 witnesses in 3 minutes' });
    this.game.hud.toast('WHISPERER SHIFT', `Whisper ${SHIFT_GOAL} witnesses in ${SHIFT_S} s - finish pays ${PAY.job} dollars`);
    for (let i = 0; i < SHIFT_GOAL; i++) {
      const ang = (i / SHIFT_GOAL) * Math.PI * 2 + 0.6;
      const r = 11 + (i % 2) * 5;
      const x = HUB.x + Math.cos(ang) * r, z = HUB.z + Math.sin(ang) * r;
      const female = i % 2 === 1;
      const model = new CharacterModel(female ? MODELS.woman : MODELS.man);
      model.applyLook(randomLook('casual', female, () => 0.15 + i * 0.13));
      model.object.position.set(x, 0, z);
      model.object.rotation.y = Math.atan2(HUB.x - x, HUB.z - z);
      model.whenReady.then(() => { if (!this.disposed) model.play('idle', 0); }).catch(() => {});
      this.group.add(model.object);
      this.targets.push({ model, x, z, alive: true, leaving: false, leaveT: 0, seed: Math.random() * Math.PI * 2 });
    }
  }

  private endShift(win: boolean, why: string) {
    if (!this.shifting && this.targets.length === 0) return;
    this.shiftLeft = 0;
    this.rings.visible = false;
    this.rings.count = 0;
    const done = this.done;
    for (const t of this.targets) this.group.remove(t.model.object);
    this.targets.length = 0;
    this.setHud('');
    if (win) {
      this.shifts++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'witness whisperer shift' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'witness-whisperer' });
      this.game.hud.toast('SHIFT COMPLETE!', `${why} - +${PAY.job} dollars`);
      this.sound(HUB.x, HUB.z);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'witness-whisperer' });
      this.game.hud.toast('SHIFT FAILED', `${why} - ${done}/${SHIFT_GOAL} whispered`);
    }
  }

  update(dt: number) {
    this.offered = false;
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const list = this.witnessList();
    const camHub = Math.hypot(cam.x - HUB.x, cam.z - HUB.z);
    if (!this.shifting && list.length === 0 && camHub > NEAR) { this.setHud(''); return; }
    const p = this.game.player;
    const interact = (this.game as any).interact;

    if (this.shifting) {
      this.shiftLeft -= dt;
      if (this.shiftLeft <= 0) { this.endShift(false, 'Time ran out'); return; }
      // One blip: the nearest still-standing target.
      let nearest: Target | null = null, nd = Infinity;
      for (const t of this.targets) {
        if (!t.alive) continue;
        const d = (t.x - p.position.x) ** 2 + (t.z - p.position.z) ** 2;
        if (d < nd) { nd = d; nearest = t; }
      }
      if (nearest) { this.blip.x = nearest.x; this.blip.z = nearest.z; this.game.frameBlips.push(this.blip); }
      if (!p.vehicle && !this.game.dead && interact?.offer) {
        for (const t of this.targets) {
          if (!t.alive) continue;
          if ((p.position.x - t.x) ** 2 + (p.position.z - t.z) ** 2 > RANGE * RANGE) continue;
          this.offered = true;
          interact.offer({
            id: `witness-whisperer-target-${this.targets.indexOf(t)}`, x: t.x, y: 1, z: t.z, r: RANGE, priority: 6, hold: HOLD_S,
            label: `Hold to whisper witness - ${this.done}/${SHIFT_GOAL} (masked +25%)`,
            act: () => this.bribeTarget(t),
          });
        }
      }
      if (camHub < NEAR) {
        for (const t of this.targets) {
          if (t.leaving) {
            const dx = t.x - HUB.x, dz = t.z - HUB.z, d = Math.hypot(dx, dz) || 1;
            t.x += (dx / d) * 3.5 * dt; t.z += (dz / d) * 3.5 * dt;
            t.model.object.position.set(t.x, 0, t.z);
            t.model.object.rotation.y = Math.atan2(dx, dz);
            t.leaveT -= dt;
            t.model.update(dt);
            if (t.leaveT <= 0) this.group.remove(t.model.object);
          } else if (t.alive) {
            t.model.object.position.set(t.x + Math.sin(this.game.time * 0.8 + t.seed) * 0.12, 0, t.z);
            t.model.object.rotation.y = Math.atan2(p.position.x - t.x, p.position.z - t.z);
            t.model.update(dt);
          }
        }
      }
      this.setHud(`WHISPERER SHIFT - ${this.done}/${SHIFT_GOAL} whispered - ${Math.ceil(Math.max(0, this.shiftLeft))} s left`);
    }

    // Rings: hub always when near, targets while shifting.
    this.rings.visible = this.shifting || camHub < NEAR;
    if (this.rings.visible) {
      this.rings.count = 1 + (this.shifting ? SHIFT_GOAL : 0);
      this.rings.setMatrixAt(0, this.m4.makeTranslation(HUB.x, 0.06, HUB.z));
      this.rings.setColorAt(0, this.tmpColor.set(this.shifting ? 0x3cdc5a : 0xffd23f));
      for (let i = 0; i < this.targets.length; i++) {
        const t = this.targets[i];
        this.rings.setMatrixAt(i + 1, this.m4.makeTranslation(t.x, 0.06, t.z));
        this.rings.setColorAt(i + 1, this.tmpColor.set(t.alive ? 0xff4455 : 0x3cdc5a));
      }
    } else this.rings.count = 0;

    // Real flagged witnesses: nearest within 4 m gets the hold-to-whisper offer.
    if (!p.vehicle && !this.game.dead && interact?.offer && list.length > 0) {
      let best: WitnessLike | null = null, bestD2 = RANGE * RANGE;
      for (let i = 0; i < list.length; i++) {
        const w = list[i];
        if (!w.ped || w.ped.alive === false || w.t <= 0) continue;
        const d2 = (w.ped.position.x - p.position.x) ** 2 + (w.ped.position.z - p.position.z) ** 2;
        if (d2 <= bestD2) { bestD2 = d2; best = w; }
      }
      if (best) {
        this.offered = true;
        interact.offer({
          id: 'witness-whisperer-bribe', x: best.ped.position.x, y: best.ped.position.y + 1.2, z: best.ped.position.z,
          r: RANGE, priority: 6, hold: HOLD_S,
          label: `Hold to whisper witness - +${PAY.petty} dollars${this.masked() ? ' (masked +25%)' : ''}`,
          act: () => this.bribeReal(best!),
        });
        if (!this.shifting) this.setHud(`Witness about to call it in - ${Math.max(0, best.t).toFixed(1)}s left - hold to whisper`);
      } else if (!this.shifting) this.setHud('');
    } else if (!this.shifting) this.setHud('');

    // Hub: start a shift.
    if (!this.shifting && !p.vehicle && !this.game.dead && interact?.offer
      && (p.position.x - HUB.x) ** 2 + (p.position.z - HUB.z) ** 2 < 36) {
      this.game.frameBlips.push(this.blip);
      interact.offer({
        id: 'witness-whisperer-shift', x: HUB.x, y: 1, z: HUB.z, r: 6, priority: 3, hold: 1,
        label: `Start whisperer shift - ${SHIFT_GOAL} witnesses, finish ${PAY.job} dollars`,
        act: () => this.startShift(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    for (const t of this.targets) this.group.remove(t.model.object);
    this.targets.length = 0;
    this.shiftLeft = 0;
    this.cd.clear();
    this.rings.dispose();
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).witnessWhisperer;
  }
}
