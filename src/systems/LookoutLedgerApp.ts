/**
 * S1311 Lookout Ledger App - post a pair of eyes, cash the lookout.
 * Phone app (key 'lookout'): for 20 dollars a lookout ped (R9) watches a
 * blipped corner for 3 minutes. Every wanted unit (game.wanted.units cars,
 * police vehicles, or a dispatched patrol car) passing within 30 m is
 * called in for PAY.petty; a clean post with 4 call-ins pays PAY.big.
 * A rival lookout ped contests the same corner: the player caught within
 * 3 m loses 10 s and taints the post.
 * Hours 09:00-23:00, on foot to post. At most 2 peds, 2 patrol cars,
 * one blip, one phone app, 1 Hz call-in check.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const COST = 20;
const DURATION = 180;
const CALL_DIST = 30;
const CLEAR_DIST = 38;
const NEED = 4;
const OPEN_H = 9, CLOSE_H = 23;
const PITCH = 82, OFFSET = 12.6;
const RIVAL_CATCH = 3;
const RIVAL_CD = 10;
const DISPATCH_EVERY = 12;
const NEAR = 300;

const _v = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return tint(n, hex);
}

export class LookoutLedgerApp implements System {
  static anchor = { x: 12, z: -12, r: 500 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private ring: InstHandle;
  private pulse: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: 12, z: -12, color: '#ffd23f', size: 10 };

  private state: 'idle' | 'active' = 'idle';
  private cx = 0; private cz = 0;
  private timeLeft = 0;
  private callIns = 0;
  private tainted = false;
  private pollT = 0;
  private rivalCd = 0;
  private dispatchT = 0;
  private lookout: CharacterModel | null = null;
  private rival: CharacterModel | null = null;
  private rivalWp = 0;
  private patrols: Vehicle[] = [];
  private patrolWp: number[] = [];
  private seen = new Map<Vehicle, boolean>(); // car -> inside call range
  private cooldown = 0;
  private totalEarned = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).lookoutLedgerApp = this;
    this.group.name = 'lookout-ledger';
    this.dyn.name = 'lookout-ledger-dyn';
    this.dyn.visible = false;
    this.buildStatic();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    this.ring = inst.add('ring', { x: 12, y: 0.06, z: -12, scale: 3, color: 0xffd23f, owner: this.dyn, visible: false });
    this.pulse = inst.add('ringThin', { x: 12, y: 0.08, z: -12, scale: 30, color: 0x3cdc5a, owner: this.dyn, visible: false });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.finish(false, 'Lookout scattered - you went down'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try { phone.registerApp({ key: 'lookout', name: 'LOOKOUT LEDGER', glyph: 'L', bg: '#7a4a12', rows: () => this.rows() }); } catch { /* phone optional */ }
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dyn.visible,
      callIns: this.callIns,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      tainted: this.tainted,
      corner: this.state === 'active' ? { x: this.cx, z: this.cz } : null,
      peds: (this.lookout ? 1 : 0) + (this.rival ? 1 : 0),
      patrols: this.patrols.length,
      hoursOpen: this.hoursOpen(),
      totalEarned: this.totalEarned,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.35, 2.6, 0.35), 12, 1.3, -12, 0x4a3a28));
    parts.push(part(new THREE.BoxGeometry(2.6, 0.9, 0.12), 12, 2.25, -12, 0x7a4a12));
    parts.push(part(new THREE.BoxGeometry(2.8, 0.12, 0.3), 12, 2.75, -12, 0xffd23f));
    parts.push(part(new THREE.CylinderGeometry(0.5, 0.4, 0.8, 8), 13.8, 0.4, -10.8, 0xc8372a));
    parts.push(part(new THREE.BoxGeometry(0.9, 1.0, 0.9), 10.2, 0.5, -10.8, 0x39434e));
    parts.push(part(new THREE.CylinderGeometry(0.08, 0.08, 2.2, 6), 10.2, 1.1, -10.8, 0x111111));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private cornerFor(p: { x: number; z: number }): { x: number; z: number } {
    const bx = Math.round(p.x / PITCH) * PITCH;
    const bz = Math.round(p.z / PITCH) * PITCH;
    return { x: bx + (p.x - bx >= 0 ? OFFSET : -OFFSET), z: bz + (p.z - bz >= 0 ? OFFSET : -OFFSET) };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private rows(): { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] {
    if (this.disposed) return [{ t: 'Lookout Ledger closed', dim: true }];
    const open = this.hoursOpen();
    const rows: { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] = [];
    if (this.state === 'active') {
      rows.push({ t: `POST LIVE ${this.callIns}/${NEED} CALLED IN`, s: `${Math.ceil(this.timeLeft)} s left${this.tainted ? ' - TAINTED by the rival' : ' - clean'}`, c: this.tainted ? '#ff6b6b' : '#3cdc5a' });
      rows.push({ t: 'Recall the lookout', s: 'End the post now - no big payout', c: '#ff9a5a', act: () => this.finish(false, 'Lookout recalled') });
    } else {
      rows.push({ t: open ? 'Open 09:00-23:00' : `Closed - opens ${OPEN_H}:00`, s: this.cooldown > 0 ? `Next post in ${Math.ceil(this.cooldown)} s` : `${COST} dollars - 3 minutes - 4 call-ins pay ${PAY.big} dollars`, c: open ? '#ffd23f' : '#888888', dim: !open || this.cooldown > 0, act: () => this.post() });
      rows.push({ t: 'How it pays', s: `Wanted unit within 30 m: +${PAY.petty} dollars each. Clean 4 call-ins: +${PAY.big} dollars. Rival within 3 m: -10 s, post tainted`, c: '#8ef2ff' });
      rows.push({ t: `Lifetime lookout earnings`, s: `${this.totalEarned} dollars banked`, c: '#3cdc5a', dim: this.totalEarned === 0 });
    }
    const w = (this.game as any).wanted;
    rows.push({ t: w?.level ? `${'★'.repeat(Math.min(5, w.level))} Wanted - units are worth calling in` : 'Clean - patrol cars still pass', s: 'Raise heat or wait for patrols', c: w?.level ? '#ff6b6b' : '#aaa', dim: !w?.level });
    return rows;
  }

  private post() {
    if (this.disposed || this.state === 'active' || this.cooldown > 0) return;
    if (this.game.dead || this.game.player.vehicle) { this.game.hud.toast('LOOKOUT LEDGER', 'Get on foot to post a lookout'); return; }
    if (!this.hoursOpen()) { this.game.hud.toast('LOOKOUT LEDGER CLOSED', `Posts run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (this.game.player.cash < COST) { this.game.hud.toast('NOT ENOUGH CASH', `${COST} dollars needed`); return; }
    const c = this.cornerFor(this.game.player.position);
    this.cx = c.x; this.cz = c.z;
    this.game.bus.emit('cash', { amount: -COST, reason: 'lookout post' });
    this.state = 'active';
    this.timeLeft = DURATION; this.callIns = 0; this.tainted = false;
    this.pollT = 0; this.rivalCd = 0; this.dispatchT = 6; this.rivalWp = 0;
    this.seen.clear();
    this.dyn.visible = true;
    this.spawnPeds();
    this.ring.set(this.cx, 0.06, this.cz, 3.2); this.ring.setVisible(true);
    this.blip.x = this.cx; this.blip.z = this.cz; this.blip.color = '#ffd23f';
    this.game.bus.emit('mission', { kind: 'start', id: 'lookout-ledger', text: 'Lookout posted - call in 4 wanted units' });
    this.game.hud.toast('LOOKOUT POSTED', `Corner ${Math.round(this.cx)}, ${Math.round(this.cz)} - 3 minutes, ${COST} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnPeds() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('gang', false, () => 0.17));
      m.object.position.set(this.cx, 0, this.cz);
      m.object.rotation.y = Math.PI / 4;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.dyn.add(m.object);
      this.lookout = m;
    } catch { this.lookout = null; }
    try {
      const r = new CharacterModel(MODELS.woman);
      r.applyLook(randomLook('worker', true, () => 0.43));
      r.object.position.set(this.cx + 6, 0, this.cz + 6);
      r.whenReady.then(() => r.play('idle', 0)).catch(() => {});
      this.dyn.add(r.object);
      this.rival = r;
    } catch { this.rival = null; }
  }

  private rivalTarget(): { x: number; z: number } {
    return { x: this.cx + [6, -6, -6, 6][this.rivalWp % 4], z: this.cz + [6, 6, -6, -6][this.rivalWp % 4] };
  }

  private updatePeds(dt: number, elapsed: number) {
    if (this.lookout) {
      const o = this.lookout.object;
      o.position.set(this.cx, 0, this.cz);
      o.rotation.y = Math.PI / 4 + Math.sin(elapsed * 0.5) * 0.6;
      try { this.lookout.update(dt); } catch { /* clip loading */ }
    }
    if (this.rival) {
      const o = this.rival.object;
      const t = this.rivalTarget();
      const dx = t.x - o.position.x, dz = t.z - o.position.z;
      const d = Math.hypot(dx, dz);
      if (d < 1.2) this.rivalWp++;
      else {
        o.position.x += (dx / d) * 1.7 * dt;
        o.position.z += (dz / d) * 1.7 * dt;
        o.rotation.y = Math.atan2(dx, dz);
        try { this.rival.play('walk', 0); } catch { /* clip loading */ }
      }
      try { this.rival.update(dt); } catch { /* clip loading */ }
    }
  }

  private spawnPatrol() {
    if (this.patrols.length >= 2) return;
    const ang = Math.random() * Math.PI * 2;
    const x = this.cx + Math.cos(ang) * 60, z = this.cz + Math.sin(ang) * 60;
    try {
      const car = this.game.spawnVehicle('police', _v.set(x, 0.9, z), -ang + Math.PI / 2);
      if (!car || car.destroyed) return;
      car.siren = false;
      try { (car as any).driver = 'ai'; } catch { /* driver optional */ }
      this.patrols.push(car);
      this.patrolWp.push(0);
    } catch { /* spawn optional */ }
  }

  private steerPatrols(dt: number) {
    for (let i = this.patrols.length - 1; i >= 0; i--) {
      const car = this.patrols[i];
      if (!car || car.destroyed) { this.patrols.splice(i, 1); this.patrolWp.splice(i, 1); continue; }
      const wp = this.patrolWp[i] % 4;
      const tx = this.cx + [22, -22, -22, 22][wp], tz = this.cz + [22, 22, -22, -22][wp];
      const dx = tx - car.position.x, dz = tz - car.position.z;
      if (Math.hypot(dx, dz) < 6) { this.patrolWp[i]++; continue; }
      try {
        const f = car.forward(_v); f.y = 0;
        const ang = Math.atan2(f.z * dx - f.x * dz, f.x * dx + f.z * dz);
        car.input.throttle = Math.abs(ang) > 1.2 ? 0.25 : 1;
        car.input.steer = THREE.MathUtils.clamp(-ang * 2.4, -1, 1) * (car.input.throttle < 0 ? -1 : 1);
        car.input.handbrake = Math.abs(ang) > 1.1 && Math.abs(car.speed) > 12;
      } catch { /* car not ready */ }
    }
  }

  private collectCars(): Vehicle[] {
    const out: Vehicle[] = [];
    const w = (this.game as any).wanted;
    if (Array.isArray(w?.units)) for (const u of w.units) if (u?.car && !u.car.destroyed) out.push(u.car);
    for (const c of this.patrols) if (c && !c.destroyed) out.push(c);
    try {
      for (const v of this.game.vehicles) {
        if (v.destroyed || v === this.game.player.vehicle) continue;
        const spec: any = (v as any).spec;
        if (v.kind === 'police' || v.kind === 'interceptor' || spec?.lightbar === true) out.push(v);
      }
    } catch { /* vehicles optional */ }
    return out;
  }

  private poll() {
    // 1 Hz: call-ins, rival catch, patrol dispatch
    const cars = this.collectCars();
    let anyNear = false;
    for (const car of cars) {
      const d = Math.hypot(car.position.x - this.cx, car.position.z - this.cz);
      if (d <= CLEAR_DIST) {
        anyNear = d <= CALL_DIST;
        if (d <= CALL_DIST && this.seen.get(car) !== true) {
          this.seen.set(car, true);
          this.callIn(car);
          if (this.state !== 'active') return;
        }
      } else this.seen.set(car, false);
    }
    if (this.rival && this.rivalCd <= 0) {
      const pp = this.game.player.position;
      if (Math.hypot(pp.x - this.rival.object.position.x, pp.z - this.rival.object.position.z) < RIVAL_CATCH) {
        this.rivalCd = RIVAL_CD;
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.tainted = true;
        this.game.hud.toast('RIVAL GOT YOU', '-10 seconds - the post is tainted');
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
        if (this.timeLeft <= 0) { this.finish(false, 'Rival ran the clock out'); return; }
      }
    }
    this.dispatchT -= 1;
    if (this.dispatchT <= 0) {
      this.dispatchT = DISPATCH_EVERY;
      if (!anyNear && this.callIns < NEED) this.spawnPatrol();
    }
  }

  private callIn(_car: Vehicle) {
    this.callIns++;
    this.totalEarned += PAY.petty;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'lookout call-in' });
    this.pulse.set(this.cx, 0.08, this.cz, 30); this.pulse.setVisible(true);
    this.game.hud.toast(`CALL-IN ${this.callIns}/${NEED}`, `+${PAY.petty} dollars - wanted unit spotted at the corner`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.callIns >= NEED) {
      if (!this.tainted) {
        this.totalEarned += PAY.big;
        this.game.bus.emit('cash', { amount: PAY.big, reason: 'clean lookout post' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'lookout-ledger' });
        this.game.hud.toast('CLEAN POST', `4 call-ins - bonus +${PAY.big} dollars banked`);
      } else {
        this.game.bus.emit('mission', { kind: 'fail', id: 'lookout-ledger' });
        this.game.hud.toast('TAINTED POST', '4 call-ins, but the rival spoiled the bonus');
      }
      this.finish(true);
    }
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'lookout-ledger' });
      this.game.hud.toast('POST OVER', why || `Shift ended - ${this.callIns}/${NEED} call-ins`);
    }
    this.clearPost();
    this.cooldown = 15;
    this.setHud('');
  }

  private clearPost() {
    if (this.lookout) { this.dyn.remove(this.lookout.object); this.lookout = null; }
    if (this.rival) { this.dyn.remove(this.rival.object); this.rival = null; }
    for (const c of this.patrols) if (c && !c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* already gone */ } }
    this.patrols.length = 0; this.patrolWp.length = 0;
    this.seen.clear();
    this.ring.setVisible(false);
    this.pulse.setVisible(false);
    this.dyn.visible = false;
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Post over - you went down');
      this.setHud('');
      return;
    }
    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.rivalCd > 0) this.rivalCd -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
      this.updatePeds(dt, DURATION - this.timeLeft);
      this.steerPatrols(dt);
      this.pollT -= dt;
      if (this.pollT <= 0) { this.pollT = 1; this.poll(); if (this.state !== 'active') return; }
      this.blip.x = this.cx; this.blip.z = this.cz;
      this.game.frameBlips.push(this.blip);
      const secs = Math.ceil(this.timeLeft);
      this.setHud(`LOOKOUT ${this.callIns}/${NEED} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left${this.tainted ? ' - TAINTED' : ''} - rival prowls the corner`);
      return;
    }
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - 12, cam.z + 12) > NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.setHud(this.hoursOpen()
      ? (this.cooldown > 0 ? `LOOKOUT LEDGER - next post in ${Math.ceil(this.cooldown)} s` : `LOOKOUT LEDGER - post a lookout for ${COST} dollars`)
      : `LOOKOUT LEDGER ${OPEN_H}:00-${CLOSE_H}:00`);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && this.hoursOpen() && this.cooldown <= 0) {
      const c = this.cornerFor(p);
      if (Math.hypot(p.x - c.x, p.z - c.z) < 8) {
        inter.offer({
          id: 'lookout-ledger-post', x: c.x, y: 1, z: c.z, r: 5, priority: 8,
          label: `Post a lookout here - ${COST} dollars, 3 minutes`,
          act: () => this.post(),
        });
      }
    }
  }

  dispose() {
    this.disposed = true;
    if (this.state === 'active') this.state = 'idle';
    this.clearPost();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    this.ring.remove();
    this.pulse.remove();
    this.hud?.remove();
    delete (this.game as any).lookoutLedgerApp;
  }
}
