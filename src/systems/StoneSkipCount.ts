// Stone Skip Count - lead the bounce, count the skips. A stone skips on a
// shallow arc and the wind bends every skip, so you lead the throw and the
// count, not the landing spot: A/D aims, hold E charges, release throws.
// 4 stones with 3+ skips pays PAY.job, 6 pays PAY.score; sinking first costs PAY.petty.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 1840, CZ = -1210, NEAR = 300, GY_FALLBACK = 86.5;
const POND_R = 14.5, RUN_S = 240, NEED_JOB = 4, NEED_SCORE = 6, MIN_SKIPS = 3;
const THROW_X = CX - 18, THROW_Z = CZ + 6;
const STALL_X = CX - 13, STALL_Z = CZ + 3;
const BASE_AIM = Math.atan2(CX - THROW_X, CZ - THROW_Z);
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _col = (geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry => {
  const c = new THREE.Color(color), n = geo.attributes.position.count, arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
};

export class StoneSkipCount implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = GY_FALLBACK;
  private rings: InstBatch | null = null;
  private aimOrb: InstHandle | null = null;
  private throwRing: InstHandle | null = null;
  private stone: THREE.Mesh;
  private stoneGeo: THREE.BufferGeometry;
  private myGeos: THREE.BufferGeometry[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private running = false;
  private left = 0;
  private aim = BASE_AIM;
  private charging = false;
  private power = 0;
  private flying = false;
  private sx = 0; private sy = 0; private sz = 0;
  private vx = 0; private vy = 0; private vz = 0;
  private skips = 0; private throws = 0; private good = 0;
  private windX = 0; private windZ = 0; private windSpeed = 0;
  private litRings = 0;

  constructor(private game: Game) {
    (game as any).stoneSkipCount = this;
    this.group.name = 'stone-skip-count';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.build();
    this.stoneGeo = new THREE.SphereGeometry(0.22, 12, 8);
    this.stoneGeo.scale(1.25, 0.55, 1);
    this.stone = new THREE.Mesh(this.stoneGeo, mats.std({ color: 0x8a7a66, roughness: 0.85 }));
    this.stone.castShadow = false; this.stone.visible = false;
    this.group.add(this.stone);
    game.gfx.scene.add(this.group);
  }

  private build() {
    const gy = this.gy, waterY = gy + 0.3;
    const parts: THREE.BufferGeometry[] = [];
    const sand = _col(new THREE.CircleGeometry(POND_R + 2.2, 36).rotateX(-Math.PI / 2), 0xcbb27a);
    sand.translate(CX, gy + 0.06, CZ); parts.push(sand);
    const water = _col(new THREE.CircleGeometry(POND_R, 36).rotateX(-Math.PI / 2), 0x2a7fa8);
    water.translate(CX, waterY, CZ); parts.push(water);
    const deep = _col(new THREE.CircleGeometry(POND_R * 0.55, 28).rotateX(-Math.PI / 2), 0x1d5d82);
    deep.translate(CX, waterY + 0.02, CZ); parts.push(deep);
    for (let i = 0; i < 8; i++) { // dock planks from the west bank
      const a = (i / 8) * Math.PI * 2, r = POND_R + 1.2;
      const plank = _col(new THREE.BoxGeometry(1.6, 0.14, 0.7), i % 2 ? 0x8a6a40 : 0x9a7a4a);
      plank.translate(CX - POND_R + 0.4 + i * 0.85, gy + 0.22, CZ + 3.2); parts.push(plank);
    }
    for (let i = 0; i < 6; i++) { // rim rocks
      const a = i / 6 * Math.PI * 2 + 0.4;
      const rock = _col(new THREE.DodecahedronGeometry(0.5 + (i % 3) * 0.15, 0), 0x8f8a80);
      rock.translate(CX + Math.cos(a) * (POND_R + 1.6), gy + 0.3, CZ + Math.sin(a) * (POND_R + 1.6));
      parts.push(rock);
    }
    const geo = mergeGeometries(parts.map((g) => g.toNonIndexed()), false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // 5 skip rings, one inst batch, concentric on the pond.
    this.rings = inst.batch('ring', 5, { owner: this.group, color: 0xffd23f });
    for (let i = 0; i < 5; i++) {
      _m.makeTranslation(CX, waterY + 0.06, CZ);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(0xffd23f));
      this.rings.handles[i].set(CX, waterY + 0.06, CZ, 3 + i * 3);
    }
    this.aimOrb = inst.add('orb', { x: THROW_X, y: gy + 1, z: THROW_Z, scale: 0.4, color: 0x7ee06a, owner: this.group });
    this.aimOrb.setVisible(false);
    this.throwRing = inst.add('ring', { x: THROW_X, y: gy + 0.06, z: THROW_Z, scale: 1.6, color: 0xffd23f, owner: this.group });
    props.add(this.group, 'stall', { x: STALL_X, y: gy, z: STALL_Z, rotY: Math.PI / 2, text: 'STONE SKIP', color: 0x2f8f5b });
    props.add(this.group, 'lamp', { x: CX - 10, y: gy, z: CZ + 11 });
    props.add(this.group, 'floodlight', { x: CX + 12, y: gy, z: CZ - 11, rotY: Math.PI });
    props.add(this.group, 'neon', { x: CX - 8, y: gy + 4.4, z: CZ + 11.5, text: 'SKIP', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX - 8, y: gy, z: CZ + 7, rotY: 0.3 });
    props.add(this.group, 'cones', { x: CX + 4, y: gy, z: CZ + 13, rotY: 0.2 });
    props.add(this.group, 'bench', { x: CX - 22, y: gy, z: CZ - 3, rotY: Math.PI / 2 });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 18; }
  busy(): boolean { return this.running; }

  start(chargeEntry = false): void {
    if (this.running || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('POND CLOSED', 'Opens 09:00 - come back in daylight'); return; }
    if (chargeEntry && !charge(this.game, PAY.petty, 'stone skip entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    this.running = true; this.left = RUN_S; this.throws = 0; this.good = 0;
    this.flying = false; this.charging = false; this.power = 0; this.aim = BASE_AIM;
    this.stone.visible = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'stone-skip-count', text: `Get ${NEED_JOB} stones to skip 3+ times` });
    this.game.hud.toast('STONE SKIP', `Aim with A/D - hold E, release to throw - entry ${PAY.petty} dollars`);
  }

  stop(): void {
    if (!this.running) return;
    this.running = false; this.charging = false; this.flying = false; this.stone.visible = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'stone-skip-count' });
  }
  cancel(): void { this.stop(); }
  abort(): void { this.stop(); }

  private throwStone() {
    const speed = 13 + this.power * 15;
    this.sx = THROW_X; this.sy = this.gy + 1.6; this.sz = THROW_Z;
    this.vx = Math.sin(this.aim) * speed; this.vz = Math.cos(this.aim) * speed;
    this.vy = 3.2 + this.power * 2.6;
    this.flying = true; this.skips = 0; this.throws++;
    this.stone.visible = true;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(this.sx, this.sy, this.sz) });
  }

  private finish(ok: boolean) {
    this.running = false; this.flying = false; this.charging = false; this.stone.visible = false;
    if (ok) {
      const pay = this.good >= NEED_SCORE ? PAY.score : PAY.job;
      this.game.bus.emit('cash', { amount: pay, reason: this.good >= NEED_SCORE ? 'stone skip master' : 'stone skip count' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'stone-skip-count' });
      this.game.hud.toast(this.good >= NEED_SCORE ? 'SIX GREAT SKIPS' : 'STONE SKIP DONE', `+${pay} dollars - ${this.good} stones with 3+ skips`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'stone-skip-count' });
      this.game.hud.toast('TIME UP', `${this.good}/${NEED_JOB} stones with 3+ skips - try again`);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private windArrow(): string {
    if (this.windSpeed < 0.6) return 'calm';
    const a = Math.atan2(this.windX, this.windZ);
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    return `${dirs[Math.round(((a * 180 / Math.PI + 360) % 360) / 45) % 8]} ${Math.round(this.windSpeed)}`;
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; if (this.running) this.setHud(''); return; }
    this.group.visible = true;
    const w = (this.game as any).weather?.wind;
    if (w) { this.windX = w.x; this.windZ = w.z; this.windSpeed = Math.hypot(w.x, w.z); }
    const p = this.game.player.position;
    const onFoot = !this.game.dead && !this.game.player.vehicle;
    if (!this.running) {
      this.aimOrb?.setVisible(false);
      if (this.open() && onFoot && (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({ id: 'stone-skip-start', x: STALL_X, y: this.gy + 1, z: STALL_Z, r: 4, priority: 4, label: `Stone Skip - entry ${PAY.petty} dollars`, act: () => this.start(true) });
        this.game.frameBlips.push(this.blip);
      }
      return;
    }
    this.left -= d;
    if (this.left <= 0) { this.finish(this.good >= NEED_JOB); return; }
    const atThrow = onFoot && (p.x - THROW_X) ** 2 + (p.z - THROW_Z) ** 2 < 16;
    if (!this.flying && atThrow) {
      this.aim += this.game.input.axis('KeyA', 'KeyD') * 0.85 * d;
      this.aim = Math.max(BASE_AIM - 0.9, Math.min(BASE_AIM + 0.9, this.aim));
      (this.game as any).interact?.offer({ id: 'stone-skip-throw', x: THROW_X, y: this.gy + 1, z: THROW_Z, r: 3, priority: 9, hold: 60, label: this.charging ? `Charging ${Math.round(this.power * 100)}% - release to throw` : 'Hold to charge - A/D aim, release to throw', act: () => { /* polled from input */ } });
      if (!this.charging && this.game.input.down('KeyE')) { this.charging = true; this.power = 0; }
      if (this.charging) {
        if (this.game.input.down('KeyE')) this.power = Math.min(1, this.power + d / 1.2);
        else { this.charging = false; this.throwStone(); }
      }
      // predicted first landing (analytic, no allocation)
      const spd = 13 + this.power * 15, vy0 = 3.2 + this.power * 2.6;
      const t = (vy0 + Math.sqrt(vy0 * vy0 + 2 * 9.8 * (this.sy0() - (this.gy + 0.3)))) / 9.8;
      const lx = THROW_X + Math.sin(this.aim) * spd * t + this.windX * 0.5 * t * t;
      const lz = THROW_Z + Math.cos(this.aim) * spd * t + this.windZ * 0.5 * t * t;
      this.aimOrb?.set(lx, this.gy + 0.4, lz, 0.35 + this.power * 0.25);
      this.aimOrb?.setVisible(true);
      this.aimOrb?.setColor(this.charging ? 0xffd23f : 0x7ee06a);
    } else {
      this.charging = false; this.aimOrb?.setVisible(false);
    }
    if (this.flying) {
      const prevY = this.sy;
      this.vy -= 9.8 * d;
      this.vx += this.windX * 0.55 * d; this.vz += this.windZ * 0.55 * d;
      this.sx += this.vx * d; this.sy += this.vy * d; this.sz += this.vz * d;
      this.stone.position.set(this.sx, Math.max(this.gy + 0.12, this.sy), this.sz);
      this.stone.rotation.y += d * 8;
      const waterY = this.gy + 0.3;
      const inPond = (this.sx - CX) ** 2 + (this.sz - CZ) ** 2 < POND_R * POND_R;
      if (prevY >= waterY && this.sy < waterY && this.vy < 0) {
        if (inPond && Math.hypot(this.vx, this.vz) > 4.5 && this.skips < 12) {
          this.skips++; this.sy = waterY + 0.05;
          this.vy = -this.vy * 0.42; this.vx *= 0.76; this.vz *= 0.76;
          this.vx += this.windX * 0.8; this.vz += this.windZ * 0.8; // wind bends every skip
          const rd = Math.hypot(this.sx - CX, this.sz - CZ);
          const idx = Math.min(4, Math.max(0, Math.floor(rd / 3)));
          this.rings?.handles[idx]?.setColor(0x3cdc5a);
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.35, position: new THREE.Vector3(this.sx, this.sy, this.sz) });
          if (this.skips >= MIN_SKIPS && this.skips === MIN_SKIPS) this.game.bus.emit('toast', { big: `${this.skips} SKIPS!`, small: 'Keep it skipping' });
        } else {
          const wasGood = this.skips >= MIN_SKIPS;
          if (wasGood) this.good++;
          if (this.skips === 0) { const lost = takeUpTo(this.game, PAY.petty, 'stone sank first'); this.game.bus.emit('toast', { big: 'SUNK FIRST', small: `-${lost} dollars - lead the wind` }); }
          else this.game.bus.emit('toast', { big: `${this.skips} SKIP${this.skips > 1 ? 'S' : ''}`, small: wasGood ? 'Counts!' : 'Needs 3+ skips' });
          this.flying = false; this.stone.visible = false;
          for (let i = 0; i < 5; i++) this.rings?.handles[i]?.setColor(0xffd23f);
          if (this.good >= NEED_SCORE) this.finish(true);
        }
      }
      if (this.flying && (this.sy < this.gy - 1 || Math.abs(this.sx - CX) > 80 || Math.abs(this.sz - CZ) > 80)) {
        this.flying = false; this.stone.visible = false;
      }
    }
    this.game.frameBlips.push(this.blip);
    const secs = Math.max(0, Math.ceil(this.left));
    this.setHud(`SKIP ${this.good}/${NEED_JOB} - ${this.throws} thrown - wind ${this.windArrow()} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left${this.flying ? ` - ${this.skips} skips!` : this.charging ? ` - ${Math.round(this.power * 100)}%` : ''}`);
  }

  private sy0(): number { return this.gy + 1.6; }

  debug() {
    return { active: this.running, visible: this.group.visible, flying: this.flying, skips: this.skips, throws: this.throws, good: this.good, power: Math.round(this.power * 100) / 100, charging: this.charging, wind: Math.round(this.windSpeed * 10) / 10, open: this.open(), timeLeft: Math.max(0, Math.ceil(this.left)), x: CX, z: CZ };
  }

  dispose() {
    this.disposed = true; this.running = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.stoneGeo.dispose();
    this.rings?.dispose(); this.rings = null;
    this.aimOrb?.remove(); this.aimOrb = null;
    this.throwRing?.remove(); this.throwRing = null;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).stoneSkipCount;
  }
}
