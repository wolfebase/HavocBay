import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const CX = 152, CZ = 352; // pavement of street x = 164
const NEAR = 300;
const OPEN_H = 9, CLOSE_H = 19;
const BURY_COST = 50;
const DAY_LEN = 1440; // real seconds per in-game day (timeScale 1/60, 24 h)
const GY = 0.2;

interface SpotState { buried: boolean; buriedAt: number; buriedDay: number; rattled: boolean; }
interface Saved { spots: SpotState[]; dugInSet: number; totalDug: number; rivalDay: number; }

const OFFSETS: [number, number][] = [[-12, 6], [-8, 0], [0, -6], [0, 4]]; // on the pavement west of street x = 164, clear of street z = 369
const NAMES = ['Fountain Mound', 'West Path', 'East Bench', 'North Grass'];

export class TimeCapsuleDig implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private rings: InstHandle[] = [];
  private caps: InstHandle[] = [];
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private spots: SpotState[] = OFFSETS.map(() => ({ buried: false, buriedAt: 0, buriedDay: 0, rattled: false }));
  private dugInSet = 0;
  private totalDug = 0;
  private daySeq = 0;
  private prevH = -1;
  private lastDay = -1e9;
  private acc = 0;
  private isPark = false;
  private rival: CharacterModel | null = null;
  private rivalActive = false;
  private rivalTarget = -1;
  private rivalState: 'walk' | 'dig' | 'flee' = 'walk';
  private rivalT = 0;
  private rivalDoneDay = -1;
  private rivalWait = 90;

  constructor(private game: Game) {
    (game as any).timeCapsuleDig = this;
    this.group.name = 'time-capsule-dig';
    game.gfx.scene.add(this.group);
    const parks = (game.city as any)?.parks as { x: number; z: number; w: number; d: number }[] | undefined;
    this.isPark = Array.isArray(parks) && parks.some((p) => Math.abs(CX - p.x) <= p.w / 2 && Math.abs(CZ - p.z) <= p.d / 2);
    this.prevH = game.gfx.timeOfDay;
    this.load();
    this.buildStatic();
    for (const [dx, dz] of OFFSETS) {
      this.rings.push(inst.add('ring', { x: CX + dx, y: GY + 0.05, z: CZ + dz, scale: 1.6, color: 0xffd23f, owner: this.group }));
      this.caps.push(inst.add('box', { x: CX + dx, y: GY + 0.22, z: CZ + dz, sx: 0.7, sy: 0.34, sz: 0.34, color: 0x39c6ff, owner: this.group, visible: false }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildStatic() {
    const earth: THREE.BufferGeometry[] = [];
    const wood: THREE.BufferGeometry[] = [];
    for (const [dx, dz] of OFFSETS) {
      const mound = new THREE.SphereGeometry(1.5, 14, 8).toNonIndexed();
      mound.scale(1, 0.28, 1); mound.translate(CX + dx, GY, CZ + dz);
      earth.push(mound);
      const shovel = new THREE.BoxGeometry(0.08, 1.1, 0.08).toNonIndexed();
      shovel.translate(CX + dx + 1.1, GY + 0.55, CZ + dz + 0.7);
      wood.push(shovel);
      const blade = new THREE.BoxGeometry(0.28, 0.3, 0.06).toNonIndexed();
      blade.translate(CX + dx + 1.1, GY + 0.15, CZ + dz + 0.7);
      wood.push(blade);
    }
    props.add(this.group, 'sign', { x: CX, z: CZ - 14, text: 'TIME CAPSULES', color: 0xffd23f });
    props.add(this.group, 'bench', { x: CX - 8, z: CZ + 2, rotY: 0.2 });
    props.add(this.group, 'lamp', { x: CX - 8, z: CZ - 8 });
    const eg = mergeGeometries(earth, false);
    if (eg) { const m = new THREE.Mesh(eg, mats.std({ color: 0x7a5a36, roughness: 1 })); m.receiveShadow = true; m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    const wg = mergeGeometries(wood, false);
    if (wg) { const m = new THREE.Mesh(wg, mats.std({ color: 0x8a6a40, roughness: 0.85 })); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
  }

  private load() {
    try {
      const raw = (this.game as any).profile?.get?.('timecapsule', 'state', null) as Saved | null;
      if (raw && Array.isArray(raw.spots)) {
        for (let i = 0; i < 4; i++) {
          const s = raw.spots[i];
          if (s && typeof s.buried === 'boolean') {
            this.spots[i] = { buried: s.buried, buriedAt: typeof s.buriedAt === 'number' && s.buriedAt <= this.game.time ? s.buriedAt : this.game.time, buriedDay: 0, rattled: !!s.rattled };
          }
        }
        this.dugInSet = Math.max(0, Math.floor(Number(raw.dugInSet) || 0));
        this.totalDug = Math.max(0, Math.floor(Number(raw.totalDug) || 0));
        this.rivalDoneDay = Number(raw.rivalDay) || -1;
        if (this.rivalDoneDay >= 0) this.rivalDoneDay = 0; // rival state is per boot-daySeq; reset on load
      }
    } catch { /* first run / profile absent */ }
  }

  private save() {
    try { (this.game as any).profile?.set?.('timecapsule', 'state', { spots: this.spots, dugInSet: this.dugInSet, totalDug: this.totalDug, rivalDay: this.rivalDoneDay } as Saved); } catch { /* optional */ }
  }

  private ageOf(s: SpotState): number {
    const bySeq = this.daySeq - s.buriedDay;
    const byTime = Math.floor((this.game.time - s.buriedAt) / DAY_LEN);
    return Math.max(0, bySeq, byTime);
  }

  private diggable(s: SpotState): boolean { return s.buried && this.ageOf(s) >= 1; }

  private payout(s: SpotState): number {
    let pay = PAY.gig + PAY.petty * Math.max(0, this.ageOf(s) - 1);
    if ((this.game.wanted?.level ?? 0) > 0) pay = Math.round(pay * 1.25);
    return pay;
  }

  private dayCheck(dt: number) {
    this.acc += dt; if (this.acc < 1) return;
    this.acc = 0;
    const h = this.game.gfx.timeOfDay;
    if (h >= 6 && this.prevH >= 0 && this.prevH < 6 && h - this.prevH < 2 && this.game.time - this.lastDay > 300) {
      this.lastDay = this.game.time;
      this.daySeq++;
      this.rivalWait = 45 + Math.random() * 60;
    }
    this.prevH = h;
  }

  private bury(i: number) {
    const s = this.spots[i];
    if (s.buried || this.game.player.cash < BURY_COST) {
      if (!s.buried) this.game.hud.toast('NOT ENOUGH CASH', `${BURY_COST} dollars needed`);
      return;
    }
    this.game.bus.emit('cash', { amount: -BURY_COST, reason: 'time capsule' });
    s.buried = true; s.buriedAt = this.game.time; s.buriedDay = this.daySeq; s.rattled = false;
    this.save();
    this.game.hud.toast('CAPSULE BURIED', `${NAMES[i]} - come back a later day to dig it up`);
  }

  private dig(i: number) {
    const s = this.spots[i];
    if (!this.diggable(s)) return;
    const pay = this.payout(s);
    s.buried = false; s.rattled = false;
    this.dugInSet++; this.totalDug++;
    this.save();
    this.game.bus.emit('cash', { amount: pay, reason: 'time capsule dig' });
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    this.game.hud.toast('CAPSULE RECOVERED', `+${pay} dollars${wanted ? ' (wanted +25%)' : ''} - set ${Math.min(this.dugInSet, 4)}/4`);
    if (this.dugInSet >= 4) {
      this.dugInSet = 0; this.save();
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'time capsule set complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'time-capsule-set' });
      this.game.hud.toast('SET COMPLETE', `Four capsules banked - +${PAY.big} dollars bonus`);
    }
  }

  private spawnRival(target: number) {
    if (this.rival) return;
    this.rival = new CharacterModel(MODELS.woman);
    this.rival.applyLook(randomLook('gang', true, () => 0.37));
    this.rival.object.position.set(CX, GY, CZ);
    this.rival.object.rotation.y = Math.atan2(CX + OFFSETS[target][0] - CX, CZ + OFFSETS[target][1] - CZ);
    this.rival.whenReady.then(() => this.rival?.play('walk', 0)).catch(() => {});
    this.group.add(this.rival.object);
    this.rivalActive = true; this.rivalTarget = target; this.rivalState = 'walk'; this.rivalT = 0;
  }

  private endRival() {
    if (this.rival) { this.group.remove(this.rival.object); this.rival = null; }
    this.rivalActive = false; this.rivalTarget = -1;
  }

  private updateRival(dt: number) {
    if (!this.rival || !this.rivalActive || this.rivalTarget < 0) return;
    const [dx, dz] = OFFSETS[this.rivalTarget];
    const tx = CX + dx, tz = CZ + dz;
    const p = this.rival.object.position;
    if (this.rivalState === 'walk') {
      const d = Math.hypot(tx - p.x, tz - p.z);
      if (d < 0.4) { this.rivalState = 'dig'; this.rivalT = 8; this.rival.whenReady.then(() => this.rival?.play('idle', 0)).catch(() => {}); }
      else { const sp = 2.2; p.x += ((tx - p.x) / d) * sp * dt; p.z += ((tz - p.z) / d) * sp * dt; this.rival.object.rotation.y = Math.atan2(tx - p.x, tz - p.z); this.rival.update(dt); }
    } else if (this.rivalState === 'dig') {
      this.rivalT -= dt; this.rival.update(dt);
      if (this.rivalT <= 0) {
        const s = this.spots[this.rivalTarget];
        if (s.buried) { s.buried = false; this.save(); this.game.hud.toast('RIVAL STOLE A CAPSULE', `${NAMES[this.rivalTarget]} is gone - re-bury it to finish a set`); }
        this.rivalDoneDay = this.daySeq; this.rivalState = 'flee';
      }
    } else {
      const away = Math.hypot(p.x - CX, p.z - CZ);
      if (away > 16) { this.endRival(); return; }
      p.x += (p.x - CX) * 0.5 * dt; p.z += (p.z - CZ) * 0.5 * dt; this.rival.update(dt);
    }
    const pp = this.game.player.position;
    if (this.rivalState === 'dig' && Math.hypot(pp.x - p.x, pp.z - p.z) < 3 && !this.game.player.vehicle) {
      const s = this.spots[this.rivalTarget];
      if (s.buried) { s.rattled = true; this.save(); }
      this.rivalDoneDay = this.daySeq;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'caught rival digger' });
      this.game.hud.toast('RIVAL CAUGHT', `+${PAY.petty} dollars - capsule rattled: next dig holds 10 s`);
      this.rivalState = 'flee';
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    this.dayCheck(dt);
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) <= NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); if (this.rivalActive) this.endRival(); return; }
    const h = this.game.gfx.timeOfDay;
    const open = h >= OPEN_H && h < CLOSE_H;
    const buried = this.spots.filter((s) => s.buried).length;
    const diggable = this.spots.filter((s) => this.diggable(s)).length;
    const t = this.game.time;
    for (let i = 0; i < 4; i++) {
      const [dx, dz] = OFFSETS[i];
      const s = this.spots[i];
      const pulse = 1.5 + (this.diggable(s) ? Math.sin(t * 5) * 0.18 : 0);
      this.rings[i].set(CX + dx, GY + 0.05, CZ + dz, pulse);
      this.rings[i].setColor(s.rattled ? 0xff4444 : this.diggable(s) ? 0x7dff6a : s.buried ? 0x39c6ff : 0xffd23f);
      this.caps[i].setVisible(s.buried);
      if (s.buried) { this.caps[i].setTRS(CX + dx, GY + 0.22, CZ + dz, 0.7, 0.34, 0.34, Math.PI / 2); this.caps[i].setColor(s.rattled ? 0xff8844 : 0x39c6ff); }
    }
    if (open && !this.game.dead) {
      const digIdx = this.spots.findIndex((s) => this.diggable(s));
      const emptyIdx = this.spots.findIndex((s) => !s.buried);
      if (digIdx >= 0) { this.blip.x = CX + OFFSETS[digIdx][0]; this.blip.z = CZ + OFFSETS[digIdx][1]; this.blip.color = '#7dff6a'; this.game.frameBlips.push(this.blip); }
      else if (emptyIdx >= 0) { this.blip.x = CX + OFFSETS[emptyIdx][0]; this.blip.z = CZ + OFFSETS[emptyIdx][1]; this.blip.color = '#ffd23f'; this.game.frameBlips.push(this.blip); }
      else { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#88aaff'; this.game.frameBlips.push(this.blip); }
      const p = this.game.player.position;
      if (!this.game.player.vehicle) {
        for (let i = 0; i < 4; i++) {
          const [dx, dz] = OFFSETS[i];
          if (Math.hypot(p.x - (CX + dx), p.z - (CZ + dz)) > 4) continue;
          const s = this.spots[i];
          if (!s.buried) {
            (this.game as any).interact?.offer({ id: `time-capsule-bury-${i}`, x: CX + dx, y: 1, z: CZ + dz, r: 4, priority: 5, hold: 1.5, label: `Bury a time capsule at ${NAMES[i]} - ${BURY_COST} dollars`, act: () => this.bury(i) });
          } else if (this.diggable(s)) {
            const hold = s.rattled ? 10 : 2;
            (this.game as any).interact?.offer({ id: `time-capsule-dig-${i}`, x: CX + dx, y: 1, z: CZ + dz, r: 4, priority: 6, hold, label: `Dig up ${NAMES[i]} capsule - hold to work - +${this.payout(s)} dollars${s.rattled ? ' (rattled)' : ''}`, act: () => this.dig(i) });
          } else {
            (this.game as any).interact?.offer({ id: `time-capsule-wait-${i}`, x: CX + dx, y: 1, z: CZ + dz, r: 4, priority: 3, label: `${NAMES[i]} capsule buried - diggable on a later day`, act: () => this.game.hud.toast('TOO SOON', 'Time capsules need a later in-game day') });
          }
        }
      }
      if (this.rivalDoneDay !== this.daySeq && !this.rivalActive && buried > 0) {
        this.rivalWait -= dt;
        if (this.rivalWait <= 0) {
          const idx = this.spots.findIndex((s) => this.diggable(s));
          if (idx >= 0) this.spawnRival(idx); else this.rivalWait = 60;
        }
      }
    } else if (Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 60) {
      this.setHud(open ? `Time Capsules - ${buried}/4 buried, ${diggable} diggable` : `Time Capsules open 09:00-19:00 (${Math.floor(h)}:00 now) - ${buried}/4 buried`);
    } else this.setHud('');
    if (open && Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 60) {
      this.setHud(`Time Capsules ${this.isPark ? 'in the park' : 'at the dig site'} - ${buried}/4 buried, ${diggable} diggable, set ${this.dugInSet}/4`);
    }
    this.updateRival(dt);
  }

  busy(): boolean { return this.rivalActive; }

  debug() {
    return { active: true, visible: this.group.visible, buried: this.spots.filter((s) => s.buried).length, diggable: this.spots.filter((s) => this.diggable(s)).length, day: this.daySeq, park: this.isPark, rival: this.rivalActive, dugInSet: this.dugInSet };
  }

  dispose() {
    this.disposed = true;
    this.endRival();
    for (const h of this.rings) h.remove();
    for (const h of this.caps) h.remove();
    this.rings.length = 0; this.caps.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).timeCapsuleDig;
  }
}
