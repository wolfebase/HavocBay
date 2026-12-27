/**
 * S1300 - Flash Mob App. Phone tile "FLASH MOB" (10 dollars, 15:00-22:00,
 * on foot) summons 8 dancers to the square at (316,-24) on the x = 328 pavement for 3 minutes.
 * Hold the prompt at each of 4 blipped beat markers to pay PAY.petty
 * (double for a beat done under 40 s since the last one) and grow the
 * crowd by 2 dancers. All 4 beats pays PAY.petty. A cop walks in after
 * 90 s and disperses the mob; being caught within 3 m of him costs
 * 25 heat. Crowd peds come from game.pedestrians.spawnAt when it is
 * there, local CharacterModels otherwise. At most 16 dancers, 1 cop,
 * 1 blip, 1 Hz bookkeeping.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

// Relocated S2874: old centre (205, -41) was inside a midtown building; now on the x = 328 pavement at (316, -24).
// Show spot: 319,2,-24,19,310,2,-30 (kerb of x = 328, looking at the west speakers).
const CX = 316, CZ = -24, NEAR = 320;
const COST = 10, DUR = 180, COP_AT = 90, MAX_DANCERS = 16, BPM = 120;
const BEAT_OFF: [number, number][] = [[-7, -5], [3, -5], [3, 5], [-7, 5]];
const START_H = 15, END_H = 22;

export class FlashMobApp implements System {
  static anchor = { x: CX, z: CZ, r: 130 };

  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private phoneRegistered = false;
  private phoneRetry = 0;

  private live = false;
  private elapsed = 0;
  private lastBeatAt = 0;
  private beatDone = [false, false, false, false];
  private bigPaid = false;
  private crowd: CharacterModel[] = [];
  private cityPeds: any[] = [];
  private cop: CharacterModel | null = null;
  private copActive = false;
  private copCaught = false;
  private beatRings: InstHandle[] = [];
  private centreRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff2ec4', size: 10 };
  private acc = 0;
  private musicPrev: string | null = null;
  private musicHeld = false;

  constructor(private game: Game) {
    (game as any).flashMobApp = this;
    this.group.name = 'flash-mob';
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
    this.buildProps();
    for (let i = 0; i < 4; i++) {
      this.beatRings.push(inst.add('ring', { x: CX + BEAT_OFF[i][0], y: 0.06, z: CZ + BEAT_OFF[i][1], scale: 1.6, color: 0xff2ec4, owner: this.group, visible: false }));
    }
    this.centreRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 8, color: 0x2ec4ff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3ec;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.registerPhone();
  }

  private buildProps() {
    const parts: THREE.BufferGeometry[] = [];
    for (const sx of [-6, -2]) {
      const g = new THREE.BoxGeometry(1.2, 2.2, 1.2).toNonIndexed();
      g.translate(CX + sx, 1.1, CZ - 6);
      parts.push(g);
      const top = new THREE.BoxGeometry(1.5, 0.25, 1.5).toNonIndexed();
      top.translate(CX + sx, 2.35, CZ - 6);
      parts.push(top);
    }
    const pole = new THREE.CylinderGeometry(0.09, 0.09, 5, 6).toNonIndexed();
    pole.translate(CX, 2.5, CZ - 6);
    parts.push(pole);
    // Merge with vertex colours so speakers / tops read apart.
    const geos: THREE.BufferGeometry[] = [];
    const tint = (g: THREE.BufferGeometry, hex: number) => {
      const n = g.attributes.position.count, c = new THREE.Color(hex);
      const a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      return g;
    };
    for (let i = 0; i < parts.length; i++) geos.push(tint(parts[i], i % 3 === 1 ? 0xffd23f : 0x23262e));
    const geo = mergeGeometries(geos, false);
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.castShadow = false;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'flashmob', name: 'FLASH MOB', glyph: '♪', bg: '#d63384',
          rows: () => [
            { t: 'Flash Mob', s: this.live ? `Live - ${this.beatDone.filter(Boolean).length}/4 beats, ${this.dancerCount()} dancers` : `Open ${START_H}:00-${END_H}:00`, c: '#ffb3ec' },
            { t: this.live ? 'Mob is dancing' : `Summon the street - ${COST} dollars`, s: this.live ? 'Hit all 4 beats before the cop' : '8 dancers, 4 beats, 3 minutes', act: () => this.summon() },
            { t: 'Beats pay', s: `${PAY.petty} dollars each, more under 40 s, all 4 pays ${PAY.petty}`, c: '#ffd23f' },
          ],
        });
        this.phoneRegistered = true;
      } catch { /* phone optional */ }
    }
  }

  private dancerCount(): number {
    let n = this.crowd.length;
    for (const p of this.cityPeds) if (p?.alive !== false) n++;
    return n;
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= START_H && h < END_H; }

  summon() {
    if (this.disposed || this.live) return;
    if (this.game.dead) return;
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT', 'Flash mobs are a feet-only thing'); return; }
    if (!this.inHours()) { this.game.hud.toast('FLASH MOB', `The street only dances ${START_H}:00-${END_H}:00`); return; }
    if (this.game.player.cash < COST) { this.game.hud.toast('NOT ENOUGH CASH', `${COST} dollars needed`); return; }
    this.game.bus.emit('cash', { amount: -COST, reason: 'flash mob' });
    this.live = true;
    this.elapsed = 0;
    this.lastBeatAt = 0;
    this.beatDone = [false, false, false, false];
    this.bigPaid = false;
    this.copActive = false;
    this.copCaught = false;
    this.spawnDancers(8);
    this.group.visible = true;
    this.refreshBeatRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'flash-mob', text: 'Dance the 4 beats' });
    this.game.bus.emit('toast', { big: 'FLASH MOB!', small: 'Hold the prompt at each glowing beat - grow the crowd' });
    this.startMusic();
    this.setHud(`FLASH MOB 3:00 - beat 1/4 - ${this.dancerCount()} dancers`);
  }

  private spawnDancers(n: number) {
    let made = 0;
    for (let i = 0; i < n && this.dancerCount() < MAX_DANCERS && made < n; i++) {
      const a = (this.dancerCount() / MAX_DANCERS) * Math.PI * 2 + Math.random() * 0.5;
      const r = 4 + (this.dancerCount() % 4) * 0.7;
      const x = CX + Math.cos(a) * r, z = CZ + Math.sin(a) * r;
      if (this.tryCityPed(x, z)) { made++; continue; }
      const female = Math.random() < 0.5;
      const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', female, () => Math.random()));
      m.object.position.set(x, 0, z);
      m.object.rotation.y = Math.atan2(CX - x, CZ - z);
      this.group.add(m.object);
      this.crowd.push(m);
      made++;
      m.whenReady.then(() => { if (!this.disposed && this.live) m.dance(2 + ((Math.random() * 2) | 0), BPM); }).catch(() => {});
    }
  }

  private tryCityPed(x: number, z: number): boolean {
    const ps = (this.game as any).pedestrians;
    if (!ps || typeof ps.spawnAt !== 'function') return false;
    try {
      const p: any = ps.spawnAt(x, z, Math.atan2(CX - x, CZ - z), 'casual', (q: any) => {
        try { ps.beh?.setAct?.(q, 'stand', 9999, Math.atan2(CX - x, CZ - z)); } catch { /* recycled */ }
        try { q.model?.dance?.(2, BPM); } catch { /* recycled */ }
      });
      if (p) { this.cityPeds.push(p); return true; }
    } catch { /* fall back to a local model */ }
    return false;
  }

  private spawnCop() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('police', false, () => 0.5));
    m.object.position.set(CX - 18, 0, CZ - 10);
    m.object.rotation.y = Math.atan2(CX - (CX - 18), CZ - (CZ - 10));
    this.group.add(m.object);
    this.cop = m;
    this.copActive = true;
    m.whenReady.then(() => { if (!this.disposed && this.copActive) m.play('walk', 0.1); }).catch(() => {});
    this.game.bus.emit('toast', { big: 'A COP IS COMING', small: 'Finish the beats before he reaches the square' });
    this.game.bus.emit('bark', { text: 'Break it up!', position: new THREE.Vector3(CX, 2, CZ) });
  }

  private nextBeat(): number { for (let i = 0; i < 4; i++) if (!this.beatDone[i]) return i; return -1; }

  private completeBeat(idx: number) {
    if (!this.live || this.beatDone[idx] || this.nextBeat() !== idx) return;
    this.beatDone[idx] = true;
    const fast = this.elapsed - this.lastBeatAt < 40;
    const pay = fast ? PAY.petty * 1.5 : PAY.petty;
    this.lastBeatAt = this.elapsed;
    this.game.bus.emit('cash', { amount: pay, reason: 'flash mob beat' });
    this.game.bus.emit('toast', { big: `BEAT ${idx + 1} NAILED`, small: `+${pay} dollars${fast ? ' - under 40 s, double!' : ''} - 2 more dancers join` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    this.spawnDancers(2);
    this.refreshBeatRings();
    if (this.nextBeat() < 0 && !this.bigPaid) {
      this.bigPaid = true;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'flash mob - all beats' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'flash-mob' });
      this.game.bus.emit('toast', { big: 'MOB LEGEND!', small: `All 4 beats - ${PAY.petty} dollars bonus` });
    }
    this.setHud(`FLASH MOB ${Math.max(0, Math.ceil(DUR - this.elapsed))}s - beat ${this.beatDone.filter(Boolean).length}/4 - ${this.dancerCount()} dancers`);
  }

  private refreshBeatRings() {
    const next = this.nextBeat();
    for (let i = 0; i < 4; i++) {
      const h = this.beatRings[i];
      h.setVisible(this.live);
      if (this.beatDone[i]) h.setColor(0x3cdc5a);
      else if (i === next) h.setColor(0xff2ec4);
      else h.setColor(0x8855aa);
    }
    this.centreRing.setVisible(this.live);
  }

  private startMusic() {
    try {
      const m = (this.game as any).music;
      if (m?.available && typeof m.play === 'function') {
        this.musicPrev = m.station ?? null;
        m.play('backbeat');
        this.musicHeld = true;
      }
    } catch { /* music is garnish */ }
  }

  private stopMusic() {
    if (!this.musicHeld) return;
    this.musicHeld = false;
    try {
      const m = (this.game as any).music;
      if (m?.available && typeof m.play === 'function' && this.musicPrev) m.play(this.musicPrev);
      else if (m?.available && typeof m.stop === 'function') m.stop(1.5);
    } catch { /* ignore */ }
  }

  private endMob(reason: string, small: string) {
    if (!this.live) return;
    this.live = false;
    this.setHud('');
    if (reason === 'dispersed') this.game.bus.emit('mission', { kind: 'fail', id: 'flash-mob' });
    this.game.bus.emit('toast', { big: reason.toUpperCase(), small });
    for (const m of this.crowd) { try { m.dance(0); } catch { /* gone */ } this.group.remove(m.object); }
    this.crowd.length = 0;
    this.clearCityPeds();
    if (this.cop) { try { this.cop.dance(0); } catch { /* gone */ } this.group.remove(this.cop.object); this.cop = null; }
    this.copActive = false;
    this.group.visible = false;
    this.refreshBeatRings();
    this.stopMusic();
  }

  private clearCityPeds() {
    const ps = (this.game as any).pedestrians;
    if (ps && Array.isArray(ps.peds) && typeof ps.release === 'function') {
      for (const p of this.cityPeds) {
        try {
          const i = ps.peds.indexOf(p);
          if (i >= 0) ps.release(i);
        } catch { /* already recycled */ }
      }
    }
    this.cityPeds.length = 0;
  }

  busy(): boolean { return this.live; }

  debug() {
    return {
      active: this.live,
      visible: this.group.visible,
      beats: this.beatDone.filter(Boolean).length,
      dancers: this.dancerCount(),
      elapsed: Math.round(this.elapsed),
      cop: this.copActive,
      hours: this.inHours(),
    };
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (!this.phoneRegistered) this.registerPhone();
    }
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      if (!this.live) this.group.visible = false;
      return;
    }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (!this.live) {
      if (onFoot && this.inHours() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'flash-mob-summon', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: `Summon a flash mob - ${COST} dollars`, act: () => this.summon(),
        });
      } else if (onFoot && !this.inHours() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'flash-mob-closed', x: CX, y: 1, z: CZ, r: 7, priority: 3,
          label: `Flash mobs run ${START_H}:00-${END_H}:00`, act: () => this.game.hud.toast('FLASH MOB', `The street only dances ${START_H}:00-${END_H}:00`),
        });
      }
      return;
    }

    this.elapsed += dt;
    if (this.elapsed >= DUR) { this.endMob('mob fizzled', '3 minutes up - the street drifts home'); return; }
    if (!this.copActive && this.elapsed >= COP_AT) this.spawnCop();

    // Beat offer for the next marker only (hold 1 s).
    const nb = this.nextBeat();
    if (nb >= 0 && onFoot) {
      const bx = CX + BEAT_OFF[nb][0], bz = CZ + BEAT_OFF[nb][1];
      if ((p.x - bx) ** 2 + (p.z - bz) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: `flash-mob-beat-${nb}`, x: bx, y: 1, z: bz, r: 4, priority: 6, hold: 1,
          label: `Dance beat ${nb + 1}/4 - ${PAY.petty} dollars${this.elapsed - this.lastBeatAt < 40 ? ' (double if fast)' : ''}`,
          act: () => this.completeBeat(nb),
        });
      }
    }

    // Pulse the active ring.
    if (nb >= 0) {
      const pulse = 1.6 + Math.sin(this.game.time * 6) * 0.25;
      this.beatRings[nb].set(CX + BEAT_OFF[nb][0], 0.06, CZ + BEAT_OFF[nb][1], pulse);
    }

    // Dancers bob hands-free.
    for (const m of this.crowd) {
      m.object.position.y = Math.abs(Math.sin(this.game.time * 5 + m.object.position.x)) * 0.08;
      m.update(dt);
    }

    // Cop walks to the square, then disperses the mob.
    if (this.cop && this.copActive) {
      const cp = this.cop.object.position;
      const tx = CX, tz = CZ;
      const ddx = tx - cp.x, ddz = tz - cp.z;
      const d = Math.hypot(ddx, ddz);
      if (d > 1.5) {
        const step = Math.min(d, 2.4 * dt);
        cp.x += (ddx / d) * step; cp.z += (ddz / d) * step;
        this.cop.object.rotation.y = Math.atan2(ddx, ddz);
        this.cop.update(dt);
      } else {
        const caught = Math.hypot(p.x - cp.x, p.z - cp.z) < 3;
        if (caught) {
          this.copCaught = true;
          try { this.game.wanted.addHeat(25); } catch { /* wanted optional */ }
          this.endMob('busted dancing', 'Caught within 3 m of the cop - 25 heat');
        } else {
          this.endMob('mob dispersed', 'The cop reached the square - the crowd scatters');
        }
        return;
      }
    }

    // One blip, only while live.
    this.blip.x = nb >= 0 ? CX + BEAT_OFF[nb][0] : CX;
    this.blip.z = nb >= 0 ? CZ + BEAT_OFF[nb][1] : CZ;
    this.game.frameBlips.push(this.blip);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.live = false;
    this.stopMusic();
    for (const m of this.crowd) this.group.remove(m.object);
    this.crowd.length = 0;
    this.clearCityPeds();
    if (this.cop) this.group.remove(this.cop.object);
    this.cop = null;
    for (const h of this.beatRings) h.remove();
    this.beatRings = [];
    this.centreRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).flashMobApp;
  }
}
