import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -394;
const CZ = 504;
const NEAR = 300;
const BOOTH_X = [-399, -395.5, -392, -388.5];
const BOOTH_Z = 504;
const DURATION = 240;
const HOLD_S = 1;
const FAST_S = 40;
const REFUSAL_PERIOD = 25;
const REFUSAL_S = 6;
const PENALTY = 10;
const SPOT_R = 3;
const SPOT_CD = 8;
const COOLDOWN = 15;
const OPEN_H = 6;
const CLOSE_H = 22;

const GUARD_WP: readonly (readonly [number, number])[] = [
  [-399, 504], [-388.5, 504], [-388.5, 511], [-399, 511],
];

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class HighwayMafia implements System {
  static anchor = { x: CX, z: CZ, r: 120 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private rings: InstHandle[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private refusalT = REFUSAL_PERIOD;
  private refusalLeft = 0;
  private pollT = 0;
  private spotCd = 0;
  private cooldown = 0;
  private drivers: CharacterModel[] = [];
  private guard: CharacterModel | null = null;
  private guardWp = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: BOOTH_X[0], z: BOOTH_Z, color: '#ff5a3c', size: 10 };
  private disposed = false;

  constructor(private game: Game) {
    (game as any).highwayMafia = this;
    this.group.name = 'highway-mafia';
    this.dyn.name = 'highway-mafia-dyn';
    this.dyn.visible = false;
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.dyn);
    this.buildPlaza();
    for (let i = 0; i < BOOTH_X.length; i++) {
      this.rings.push(inst.add('ring', { x: BOOTH_X[i], y: 0.08, z: BOOTH_Z, scale: 2.4, color: 0xffd23f, owner: this.group }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible,
      booths: this.idx,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      refusing: this.refusalLeft > 0,
      guard: !!this.guard,
      drivers: this.drivers.length,
      open: this.hoursOpen(),
    };
  }

  private hoursOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private buildPlaza() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      parts.push(paint(g, hex));
    };
    box(CX, 4.6, BOOTH_Z, 11, 0.35, 5, 0x2e3a44);
    for (const dx of [-5, 5]) box(CX + dx, 2.3, BOOTH_Z, 0.4, 4.6, 0.4, 0x55606a);
    for (const bx of BOOTH_X) {
      box(bx, 1.15, BOOTH_Z, 2.4, 2.3, 2.2, 0xd8cfae);
      box(bx, 1.75, BOOTH_Z + 1.12, 1.9, 0.7, 0.06, 0x18242e);
      box(bx, 2.5, BOOTH_Z, 2.7, 0.18, 2.5, 0xc0392b);
      box(bx, 0.95, BOOTH_Z + 1.12, 1.2, 0.12, 0.06, 0xffd23f);
      box(bx, 2.9, BOOTH_Z - 1.4, 1.6, 0.9, 0.12, 0x223344);
      box(bx, 2.9, BOOTH_Z - 1.44, 1.3, 0.5, 0.06, 0xffd23f);
    }
    for (let i = 0; i < 5; i++) box(-398.5 + i * 3, 0.45, BOOTH_Z + 3.4, 2.8, 0.9, 0.35, i % 2 ? 0xe8e2d4 : 0xc0392b);
    for (let i = 0; i < 7; i++) {
      const g = new THREE.ConeGeometry(0.32, 0.9, 8).toNonIndexed();
      g.translate(-398.5 + i * 2.5, 0.45, BOOTH_Z - 2.2);
      parts.push(paint(g, 0xe67e22));
    }
    for (const dx of [-5.5, -2, 2, 5.5]) {
      const g = new THREE.CylinderGeometry(0.09, 0.11, 6, 7).toNonIndexed();
      g.translate(CX + dx, 3, BOOTH_Z + 4.5);
      parts.push(paint(g, 0x3a3f4a));
      box(CX + dx, 6.1, BOOTH_Z + 4.5, 1.2, 0.3, 0.5, 0xffe9b0);
    }
    for (let i = 0; i < 5; i++) box(-398.5 + i * 3, 0.03, BOOTH_Z + 5.6, 2.6, 0.06, 0.35, 0xffffff);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
  }

  private refreshRings() {
    for (let i = 0; i < this.rings.length; i++) {
      const r = this.rings[i];
      if (!r) continue;
      if (this.state === 'active' && i < this.idx) r.setColor(0x3cdc5a);
      else if (this.state === 'active' && i === this.idx) r.setColor(0xff5a3c);
      else r.setColor(0xffd23f);
    }
  }

  private start() {
    if (this.state !== 'idle' || this.cooldown > 0) return;
    if (!this.hoursOpen()) {
      this.game.hud.toast('TOLL PLAZA CLOSED', `Collections run ${OPEN_H}:00-${CLOSE_H}:00`);
      return;
    }
    try {
      const bt = (this.game as any).bridgeTollBandit;
      if (bt && typeof bt.debug === 'function' && bt.debug().active) {
        this.game.hud.toast('BRIDGE AMBUSH LIVE', 'The night ambush is running - wait for it to end');
        return;
      }
    } catch { /* bridge feature absent: local plaza only */ }
    this.state = 'active';
    this.idx = 0;
    this.timeLeft = DURATION;
    this.elapsed = 0;
    this.refusalT = REFUSAL_PERIOD;
    this.refusalLeft = 0;
    this.pollT = 0;
    this.spotCd = 0;
    this.guardWp = 0;
    this.dyn.visible = true;
    this.spawnPeople();
    this.refreshRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'highway-mafia', text: 'Collect 4 toll cuts in order - hold at each booth' });
    this.game.hud.toast('HIGHWAY MAFIA', 'Work the 4 booths in order - hold to take each cut');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
    try { (this.game as any).music?.setMood?.('chase'); } catch { /* optional */ }
  }

  private spawnPeople() {
    for (let i = 0; i < BOOTH_X.length; i++) {
      try {
        const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
        m.applyLook(randomLook('worker', i % 2 === 1, () => 0.13 + i * 0.17));
        m.object.position.set(BOOTH_X[i] + 2.4, 0, BOOTH_Z - 2.6);
        m.object.rotation.y = Math.atan2(-2.4, 2.6);
        m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip loading */ } }).catch(() => {});
        this.dyn.add(m.object);
        this.drivers.push(m);
      } catch { /* driver ped unavailable */ }
    }
    try {
      const g = new CharacterModel(MODELS.man);
      g.applyLook(randomLook('police', false, () => 0.61));
      g.object.position.set(GUARD_WP[0][0], 0, GUARD_WP[0][1]);
      g.whenReady.then(() => { try { g.play('idle', 0); } catch { /* clip loading */ } }).catch(() => {});
      this.dyn.add(g.object);
      this.guard = g;
    } catch { this.guard = null; }
  }

  private clearPeople() {
    for (const d of this.drivers) this.dyn.remove(d.object);
    this.drivers.length = 0;
    if (this.guard) { this.dyn.remove(this.guard.object); this.guard = null; }
    this.dyn.visible = false;
  }

  private takeCut(i: number) {
    if (this.state !== 'active' || i !== this.idx) return;
    const fast = this.elapsed < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    const refusing = this.refusalLeft > 0;
    if (refusing) {
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      this.refusalLeft = 0;
      this.refusalT = REFUSAL_PERIOD;
    }
    this.game.bus.emit('cash', { amount: pay, reason: 'highway mafia toll cut' });
    this.game.bus.emit('crime', { kind: 'highway-mafia', heat: 10, position: this.game.player.position.clone() });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (refusing) {
      this.game.hud.toast(`CUT ${i + 1}/4 TAKEN MID-REFUSAL`, `+${pay} dollars - -${PENALTY} seconds`);
    } else {
      this.game.hud.toast(`CUT ${i + 1}/4 TAKEN`, `+${pay} dollars${fast ? ' (under 40 s - double)' : ''}`);
    }
    this.idx++;
    if (this.idx >= BOOTH_X.length) { this.finish(true); return; }
    this.refreshRings();
  }

  private finish(ok: boolean) {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.clearPeople();
    this.refreshRings();
    this.setHud('');
    this.cooldown = COOLDOWN;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'highway mafia collection complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'highway-mafia' });
      this.game.hud.toast('COLLECTION COMPLETE', `All 4 cuts - bonus +${PAY.gig} dollars`);
      try { (this.game as any).music?.setMood?.('calm'); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'highway-mafia' });
      this.game.hud.toast('COLLECTION OVER', `${this.idx}/4 cuts taken - no gig payout`);
      try { (this.game as any).music?.setMood?.('calm'); } catch { /* optional */ }
    }
  }

  private pollRefusal() {
    if (this.refusalLeft > 0) {
      this.refusalLeft -= 1;
      if (this.refusalLeft <= 0) { this.refusalLeft = 0; this.refusalT = REFUSAL_PERIOD; }
      return;
    }
    this.refusalT -= 1;
    if (this.refusalT <= 0) {
      this.refusalLeft = REFUSAL_S;
      this.game.hud.toast('DRIVER REFUSING', 'A driver is refusing - a take now costs 10 s');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
    }
  }

  private updateGuard(dt: number) {
    const g = this.guard;
    if (!g) return;
    const o = g.object;
    const wp = GUARD_WP[this.guardWp];
    const dx = wp[0] - o.position.x;
    const dz = wp[1] - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) {
      this.guardWp = (this.guardWp + 1) % GUARD_WP.length;
      return;
    }
    o.position.x += (dx / dist) * 2.4 * dt;
    o.position.z += (dz / dist) * 2.4 * dt;
    o.rotation.y = Math.atan2(dx, dz);
    try { g.play('walk', 0); } catch { /* clip loading */ }
    g.update(dt);
    if (this.spotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < SPOT_R) {
      this.spotCd = SPOT_CD;
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      this.game.wanted.addHeat(50);
      this.game.hud.toast('TOLL GUARD SPOTTED YOU', `-${PENALTY} seconds and heat up`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);

    if (this.state === 'idle') {
      if (camDist > NEAR) { this.group.visible = false; this.setHud(''); return; }
      this.group.visible = true;
      for (const r of this.rings) r?.setVisible(camDist < NEAR);
      if (!this.hoursOpen()) {
        this.setHud(`HIGHWAY MAFIA - collections ${OPEN_H}:00-${CLOSE_H}:00`);
        return;
      }
      const p = this.game.player.position;
      if (!this.game.dead && this.cooldown <= 0 && Math.hypot(p.x - CX, p.z - CZ) < 9) {
        (this.game as any).interact?.offer({
          id: 'highway-mafia-start', x: CX, y: 1, z: CZ, r: 9, priority: 5, hold: HOLD_S, vehicleOk: true,
          label: `Collect toll cuts - 4 booths, finish pays ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud(this.cooldown > 0 ? `HIGHWAY MAFIA - next collection in ${Math.ceil(this.cooldown)}s` : `HIGHWAY MAFIA - 4 cuts, each ${PAY.petty} dollars, finish ${PAY.gig} dollars`);
      return;
    }

    this.timeLeft -= dt;
    this.elapsed += dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    this.pollT += dt;
    if (this.pollT >= 1) {
      this.pollT = 0;
      this.pollRefusal();
      if (this.timeLeft <= 0) { this.finish(false); return; }
    }
    const bx = BOOTH_X[this.idx];
    this.blip.x = bx;
    this.blip.z = BOOTH_Z;
    this.game.frameBlips.push(this.blip);
    for (let i = 0; i < this.rings.length; i++) {
      const r = this.rings[i];
      if (r) r.setVisible(camDist < NEAR);
    }
    if (camDist < 200) {
      this.updateGuard(dt);
      for (const d of this.drivers) { try { d.update(dt); } catch { /* anim only */ } }
    } else if (this.guard) {
      const o = this.guard.object;
      const wp = GUARD_WP[this.guardWp];
      const dx = wp[0] - o.position.x;
      const dz = wp[1] - o.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist >= 1.2) {
        o.position.x += (dx / dist) * 2.4 * dt;
        o.position.z += (dz / dist) * 2.4 * dt;
        o.rotation.y = Math.atan2(dx, dz);
      } else {
        this.guardWp = (this.guardWp + 1) % GUARD_WP.length;
      }
    }
    const p = this.game.player.position;
    if (!this.game.dead && Math.hypot(p.x - bx, p.z - BOOTH_Z) < 4.5) {
      const fast = this.elapsed < FAST_S;
      const pay = fast ? PAY.petty * 2 : PAY.petty;
      const now = this.idx;
      (this.game as any).interact?.offer({
        id: `highway-mafia-booth-${now}`, x: bx, y: 1, z: BOOTH_Z, r: 4.5, priority: 6, hold: HOLD_S, vehicleOk: true,
        label: `Take cut ${now + 1}/4 - hold, +${pay} dollars${this.refusalLeft > 0 ? ' (driver refusing: -10 s)' : ''}`,
        act: () => this.takeCut(now),
      });
    }
    const secs = Math.max(0, Math.ceil(this.timeLeft));
    this.setHud(`HIGHWAY MAFIA  cut ${this.idx}/4   ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left${this.refusalLeft > 0 ? `  REFUSING ${this.refusalLeft}s` : ''}${this.spotCd > 0 ? '  GUARD ALERT' : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.clearPeople();
    this.hud?.remove();
    this.hud = null;
    for (const r of this.rings) r.remove();
    this.rings = [];
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    this.geos = [];
    delete (this.game as any).highwayMafia;
  }
}
