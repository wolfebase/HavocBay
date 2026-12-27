import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 82, CZ = -246; // crowd course centre (unchanged)
const SX = 69.5, SZ = -233; // start: pavement corner, 12.5 m west of street x 82
const NEAR = 260;
const FLOW_MIN = -320, FLOW_MAX = -172;
const DENSE_N = 3;
const DENSE_R = 9;
const HEIST_T = 240;
const GRAB_R = 3.5;

interface CrowdPed {
  m: CharacterModel;
  x: number; z: number; dir: number; speed: number; laneX: number;
}

interface Crate {
  x: number; z: number; taken: boolean; lockT: number; dense: boolean;
}

export class CrowdSurgeHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private disposed = false;
  private peds: CrowdPed[] = [];
  private guard: CharacterModel | null = null;
  private gx = CX; private gz = CZ - 6; private guardDir = 0; private guardAlert = 0;
  private crates: Crate[] = [];
  private crateBatch: InstBatch | null = null;
  private _col = new THREE.Color();
  private ring: InstHandle | null = null;
  private beam: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: SX, z: SZ, color: '#ffd23f', size: 9 };
  private active = false;
  private timeLeft = 0;
  private grabbed = 0;
  private acc = 0;
  private elapsed = 0;
  private _m = new THREE.Matrix4();

  constructor(private game: Game) {
    (game as any).crowdSurgeHeist = this;
    this.group.name = 'crowd-surge-heist';
    this.game.gfx.scene.add(this.group);

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);

    // Idle: one muted sign + lamp at the pavement corner; ring, beam and crates are run only.
    props.add(this.group, 'sign', { x: SX, z: SZ, rotY: Math.PI / 2, text: 'CROWD SURGE', color: 0x8a6a1e });
    props.add(this.group, 'lamp', { x: SX - 1.5, z: SZ + 1.5, color: 0x8a6a1e });
    this.ring = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 4, color: 0xffd23f, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: SX, y: 0, z: SZ, sx: 1.2, sy: 14, sz: 1.2, color: 0xffd23f, owner: this.group, visible: false });

    this.buildCrowd();
    this.buildGuard();
    this.buildCrates();
    this.setHud('');
  }

  private buildCrowd() {
    const kinds = ['casual', 'business', 'beach', 'worker'] as const;
    for (let i = 0; i < 12; i++) {
      const female = i % 2 === 1;
      const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      m.applyLook(randomLook(kinds[i % kinds.length], female, () => 0.1 + i * 0.07 + Math.random() * 0.05));
      const cluster = i >> 2, member = i & 3;
      const dir = cluster === 1 ? -1 : 1;
      const laneX = dir > 0 ? CX - 11 : CX + 11;
      const p: CrowdPed = {
        m, x: laneX + (member - 1.5) * 0.8,
        z: -300 + cluster * 45 + (member - 1.5) * 3,
        dir, speed: 1.3 + cluster * 0.2 + (member % 2) * 0.04, laneX,
      };
      m.object.position.set(p.x, 0, p.z);
      m.object.rotation.y = p.dir > 0 ? 0 : Math.PI;
      m.whenReady.then(() => { if (!this.disposed) m.locomote(p.speed); }).catch(() => {});
      this.group.add(m.object);
      this.peds.push(p);
    }
  }

  private buildGuard() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('police', false, () => 0.31));
    m.object.position.set(this.gx, 0, this.gz);
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
    this.guard = m;
  }

  private buildCrates() {
    const spots: [number, number][] = [
      [CX - 11, -212], [CX + 11, -237], [CX - 11, -262], [CX + 11, -287], [CX - 11, -306],
    ];
    this.crates = spots.map(([x, z]) => ({ x, z, taken: false, lockT: 0, dense: false }));
    this.crateBatch = inst.batch(prop('crateUnit'), this.crates.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.9, 0.9, 0.9) });
    for (let i = 0; i < this.crates.length; i++) this.crateBatch.setMatrixAt(i, this._m.makeTranslation(this.crates[i].x, 0.55, this.crates[i].z));
    for (let i = 0; i < this.crates.length; i++) this.crateBatch.setColorAt(i, this._col.setHex(0xffb020));
    this.crateBatch.visible = false;
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 18 && h < 23;
  }

  private onFoot(): boolean {
    return !this.game.player.vehicle && !this.game.dead;
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.timeLeft = HEIST_T;
    this.grabbed = 0;
    this.elapsed = 0;
    for (const c of this.crates) { c.taken = false; c.lockT = 0; }
    this.ring?.setVisible(true); this.beam?.setVisible(true);
    if (this.crateBatch) this.crateBatch.visible = true;
    this.tickDensity();
    this.refreshCrates();
    this.game.bus.emit('mission', { kind: 'start', id: 'crowd-surge-heist', text: 'Crowd Surge Heist: grab 5 crates in thick crowd' });
    this.game.hud.toast('CROWD SURGE HEIST', 'Grab crates only when the crowd is thick');
    const d = (this.game as any).dialogue;
    if (d && typeof d.play === 'function') {
      d.play([{ who: 'vex', text: 'Five crates are riding the crowd flow. Thick crowd hides you. Thin crowd wakes the guard.' }]).catch(() => {});
    }
  }

  private refreshCrates() {
    if (!this.crateBatch) return;
    for (let i = 0; i < this.crates.length; i++) {
      const c = this.crates[i];
      this._m.makeTranslation(c.x, c.taken ? -2 : 0.55, c.z);
      this.crateBatch.setMatrixAt(i, this._m);
      this.crateBatch.setColorAt(i, this._col.setHex(c.taken ? 0x333333 : c.lockT > 0 ? 0xff4444 : c.dense ? 0xffd23f : 0xffb020));
    }
  }

  private countDensity(cx: number, cz: number): number {
    let n = 0;
    const r2 = DENSE_R * DENSE_R;
    for (const p of this.peds) {
      const dx = p.x - cx, dz = p.z - cz;
      if (dx * dx + dz * dz < r2) n++;
    }
    const real = (this.game as any).pedestrians?.peds as { position?: THREE.Vector3 }[] | undefined;
    if (real) {
      for (const p of real) {
        const pos = p.position; if (!pos) continue;
        const dx = pos.x - cx, dz = pos.z - cz;
        if (dx * dx + dz * dz < r2) n++;
      }
    }
    return n;
  }

  private tickDensity() {
    let changed = false;
    for (const c of this.crates) {
      if (c.taken) continue;
      const dense = this.countDensity(c.x, c.z) >= DENSE_N;
      if (dense !== c.dense) { c.dense = dense; changed = true; }
    }
    if (changed) this.refreshCrates();
  }

  private nearestCrate(): Crate | null {
    const p = this.game.player.position;
    let best: Crate | null = null; let bd = GRAB_R * GRAB_R;
    for (const c of this.crates) {
      if (c.taken) continue;
      const dx = p.x - c.x, dz = p.z - c.z, d2 = dx * dx + dz * dz;
      if (d2 < bd) { bd = d2; best = c; }
    }
    return best;
  }

  private grab(c: Crate) {
    if (!this.active || c.taken || c.lockT > 0) return;
    if (c.dense) {
      c.taken = true;
      this.grabbed++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'crowd surge crate' });
      this.game.hud.toast('CLEAN GRAB', `+${PAY.job} dollars - the crowd covered you (${this.grabbed}/5)`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(c.x, 1, c.z) });
      this.refreshCrates();
      if (this.grabbed >= 5) this.finish(true);
    } else {
      c.lockT = 10;
      this.guardAlert = 6;
      try { this.game.wanted.addHeat(25); } catch { /* wanted optional */ }
      this.game.hud.toast('SPOTTED IN A THIN PATCH', '+25 heat - guard alerted, crate locked 10s');
      (this.game as any).pedestrians?.scare?.(new THREE.Vector3(c.x, 1, c.z), 18);
      this.refreshCrates();
    }
  }

  private finish(win: boolean) {
    if (!this.active) return;
    this.active = false;
    this.ring?.setVisible(false); this.beam?.setVisible(false);
    if (this.crateBatch) this.crateBatch.visible = false;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'crowd surge heist' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'crowd-surge-heist' });
      this.game.hud.toast('HEIST BANKED', `+${PAY.heist} dollars - the crowd carried the loot`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crowd-surge-heist' });
      this.game.hud.toast('HEIST FIZZLED', 'The flow thinned out before you finished');
    }
    this.setHud('');
  }

  stop() { if (this.active) this.finish(false); }
  /** ring and map point at the pavement corner while it is open; false = no offer */
  private markStart(): boolean {
    const show = this.inHours(), on = this.onFoot();
    this.ring?.set(SX, 0.06, SZ, 4); this.ring?.setVisible(show);
    if (show && on) { this.blip.x = SX; this.blip.z = SZ; this.game.frameBlips.push(this.blip); }
    return on;
  }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    this.elapsed += d;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }

    for (const p of this.peds) {
      p.z += p.dir * p.speed * d;
      if (p.z > FLOW_MAX) p.z -= FLOW_MAX - FLOW_MIN;
      if (p.z < FLOW_MIN) p.z += FLOW_MAX - FLOW_MIN;
      p.x += (p.laneX - p.x) * Math.min(1, d * 0.5);
      p.m.object.position.set(p.x, 0, p.z);
    }
    if (this.guard) {
      const pat = Math.sin(this.elapsed * 0.35);
      const tx = CX + pat * 8;
      const tz = CZ - 6 + Math.cos(this.elapsed * 0.22) * 4;
      this.guardDir = Math.atan2(tx - this.gx, tz - this.gz);
      this.gx = tx; this.gz = tz;
      if (this.guardAlert > 0) {
        this.guardAlert -= d;
        const pp = this.game.player.position;
        this.guardDir = Math.atan2(pp.x - this.gx, pp.z - this.gz);
      }
      this.guard.object.position.set(this.gx, 0, this.gz);
      this.guard.object.rotation.y = this.guardDir;
    }
    if (cam.x * cam.x + cam.z * cam.z < 1e9 && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 130 * 130) {
      for (const p of this.peds) p.m.update(d);
      this.guard?.update(d);
    }

    this.acc += d;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.active) {
        this.tickDensity();
        for (const c of this.crates) if (c.lockT > 0) c.lockT = Math.max(0, c.lockT - 1);
        this.refreshCrates();
      }
    }

    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(false); }
      else {
        const nearCrate = this.nearestCrate();
        const secs = Math.ceil(this.timeLeft);
        if (nearCrate) {
          const state = nearCrate.lockT > 0 ? `LOCKED ${Math.ceil(nearCrate.lockT)}s` : nearCrate.dense ? 'THICK CROWD - hidden' : 'THIN - guard risk';
          this.setHud(`CROWD SURGE ${this.grabbed}/5 - ${secs}s left  |  ${state}`);
        } else {
          this.setHud(`CROWD SURGE ${this.grabbed}/5 - ${secs}s left - follow the blip`);
        }
        const target = this.crates.find((c) => !c.taken) ?? this.crates[0];
        if (target) { this.blip.x = target.x; this.blip.z = target.z; this.game.frameBlips.push(this.blip); }
        if (nearCrate && this.onFoot()) {
          const label = nearCrate.lockT > 0 ? `Crate locked ${Math.ceil(nearCrate.lockT)}s`
            : nearCrate.dense ? `Grab crate (hidden) - +${PAY.job} dollars` : `Grab crate (thin crowd, +25 heat)`;
          (this.game as any).interact?.offer({
            id: 'crowd-surge-grab', x: nearCrate.x, y: 1, z: nearCrate.z, r: GRAB_R + 0.5,
            priority: 4, label, act: () => this.grab(nearCrate),
          });
        }
      }
    } else if (this.markStart() && (this.game.player.position.x - SX) ** 2 + (this.game.player.position.z - SZ) ** 2 < 100) {
      this.setHud('');
      if (this.inHours()) {
        (this.game as any).interact?.offer({
          id: 'crowd-surge-start', x: SX, y: 1, z: SZ, r: 6, priority: 3,
          label: `Start Crowd Surge Heist - 5 crates, ${PAY.heist} dollars`, act: () => this.start(),
        });
      }
    } else {
      this.setHud('');
    }

  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      grabbed: this.grabbed,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      peds: this.peds.length,
      crates: this.crates.filter((c) => !c.taken).length,
      hoursOpen: this.inHours(),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.ring?.remove();
    this.beam?.remove();
    if (this.crateBatch) { this.crateBatch.dispose(); this.crateBatch = null; }
    this.peds.length = 0;
    this.guard = null;
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).crowdSurgeHeist;
  }
}
