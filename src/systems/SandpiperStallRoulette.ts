/**
 * Sandpiper Stall Roulette - one coin, one stall, no second chance.
 * Village green corner at (1112, 260), 12-14 m off Sandpiper Lane (road x=1098),
 * 10:00-18:00, on foot. Push your luck: stand at a stall and each second of
 * charm pays more, but the guard-call risk climbs every second. Step away to
 * bank that stall. Charm all 4 stalls in 4 minutes for PAY.big plus the pot;
 * a guard call costs 10 s and +15 heat. G3 push-your-luck, R9 shoppers.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1100, CZ = 260;
const NEAR = 300;
const RUN_TIME = 240;
const OPEN_H = 10, CLOSE_H = 18;
const CHARM_R = 5;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

interface Stall { x: number; z: number; y: number; name: string; color: number; ring: InstHandle; banked: number; }
interface Shopper { m: CharacterModel; x: number; z: number; wp: number; ready: boolean; }

export class SandpiperStallRoulette implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private base = 0;
  private stalls: Stall[] = [];
  private shoppers: Shopper[] = [];
  private orbs: InstBatch | null = null;
  private blip: Blip = { x: 1112, z: 260, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private active = false;
  private timeLeft = 0;
  private next = 0;            // index of the stall to charm next
  private dwell = 0;           // whole seconds stood at current stall (unbanked)
  private dwellFrac = 0;       // fractional accumulator for the 1 Hz charm check
  private cooldown = 0;        // seconds after a guard call before charm resumes
  private runsDone = 0;

  private static STALL_DEFS: [number, number, string, number][] = [
    [1112, 256, 'SEA SALT', 0xffd23f],
    [1117, 261, 'LEMONADE', 0x35e0ff],
    [1112, 266, 'SHELL ART', 0xff7ad9],
    [1117, 271, 'ROPE WORK', 0x8aff6a],
  ];
  private static WP: [number, number][] = [
    [1112, 258], [1119, 264], [1113, 269], [1120, 257], [1115, 263], [1118, 269], [1111, 263], [1121, 262],
  ];

  constructor(private game: Game) {
    (game as any).sandpiperStallRoulette = this;
    void this.game.player?.position; void (this.game as any).pedestrians?.peds; void this.game.wanted?.level;
    try { const y = game.city.heightAt(1112, 260); if (Number.isFinite(y)) this.base = y; } catch { /* flat */ }
    this.group.name = 'sandpiper-stall-roulette';
    game.gfx.scene.add(this.group);
    this.buildSet();
    this.buildShoppers();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try { this.runsDone = Number(JSON.parse(localStorage.getItem('havocbay-stall-roulette') ?? '{}').runs) || 0; } catch { /* first run */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.failRun('WIPED OUT', 'Charm lost - the stalls close their shutters'); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return this.base;
  }

  private buildSet() {
    const tint = (geo: THREE.BufferGeometry, color: number) => {
      const c = new THREE.Color(color);
      const n = geo.attributes.position.count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      return geo;
    };
    const parts: THREE.BufferGeometry[] = [];
    // Green pad, kept in the block corner clear of both road lanes.
    const pad = new THREE.BoxGeometry(18, 1, 22); pad.translate(1116, this.base - 0.5, 263.5); parts.push(tint(pad, 0x4f8a46));
    const path = new THREE.BoxGeometry(3, 1.06, 22); path.translate(1112, this.base - 0.47, 263.5); parts.push(tint(path, 0xd8c49a));
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (merged) {
      this.myGeos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 1 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    for (const [x, z, name, color] of SandpiperStallRoulette.STALL_DEFS) {
      const y = this.ground(x, z);
      props.add(this.group, 'stall', { x, y, z, rotY: (x === 1117 ? -Math.PI / 2 : Math.PI / 2), text: name, color });
      const ring = inst.add('ring', { x, y: y + 0.08, z, scale: 2.2, color, owner: this.group });
      this.stalls.push({ x, z, y, name, color, ring, banked: 0 });
    }
    props.add(this.group, 'tent', { x: 1123, y: this.ground(1123, 263), z: 263, rotY: -Math.PI / 2, color: 0xffd23f });
    props.add(this.group, 'neon', { x: 1112, y: this.base + 4.2, z: 254.4, rotY: Math.PI, text: 'STALL', color: 0xffd23f });
    props.add(this.group, 'bench', { x: 1120, y: this.ground(1120, 276), z: 276, rotY: Math.PI });
    props.add(this.group, 'lamp', { x: 1110, y: this.ground(1110, 275), z: 275 });
    props.add(this.group, 'crates', { x: 1125, y: this.ground(1125, 257), z: 257, rotY: 0.3, color: 0xb0793f });
    props.add(this.group, 'cart', { x: 1125, y: this.ground(1125, 270), z: 270, rotY: -0.4, color: 0x35e0ff });
    this.orbs = inst.batch('orb', 4, { owner: this.group });
    this.refreshOrbs();
  }

  private refreshOrbs() {
    if (!this.orbs) return;
    for (let i = 0; i < this.stalls.length; i++) {
      const s = this.stalls[i];
      const show = this.active && i === this.next && this.cooldown <= 0;
      _q.setFromAxisAngle(_up, 0);
      _m.compose(_p.set(s.x, s.y + 4.1, s.z), _q, _s.set(show ? 0.35 : 0.001, show ? 0.35 : 0.001, show ? 0.35 : 0.001));
      this.orbs.setMatrixAt(i, _m);
      this.orbs.setColorAt(i, new THREE.Color(s.color));
    }
    this.orbs.instanceMatrix.needsUpdate = true;
    if (this.orbs.instanceColor) this.orbs.instanceColor.needsUpdate = true;
  }

  private buildShoppers() {
    for (let i = 0; i < 8; i++) {
      try {
        const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man'] ?? MODELS[Object.keys(MODELS)[0]]);
        m.applyLook(randomLook('casual', i % 2 === 1, () => 0.17 + i * 0.09));
        const [wx, wz] = SandpiperStallRoulette.WP[i];
        m.object.position.set(wx, this.ground(wx, wz), wz);
        m.object.name = 'sandpiper-shopper';
        m.whenReady.then(() => { m.play('idle', 0); }).catch(() => {});
        this.group.add(m.object);
        this.shoppers.push({ m, x: wx, z: wz, wp: (i + 1) % 8, ready: false });
        m.whenReady.then(() => { this.shoppers[i].ready = true; }).catch(() => {});
      } catch { /* shopper optional */ }
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private pot(): number { let p = 0; for (const s of this.stalls) p += s.banked; return p; }

  private startRun() {
    if (this.active || !this.open()) return;
    this.active = true; this.timeLeft = RUN_TIME; this.next = 0; this.dwell = 0; this.dwellFrac = 0; this.cooldown = 0;
    for (const s of this.stalls) s.banked = 0;
    this.paintRings(); this.refreshOrbs();
    this.game.bus.emit('mission', { kind: 'start', id: 'sandpiper-stall-roulette', text: 'Charm 4 stalls in 4 minutes - step away to bank' });
    this.game.hud.toast('STALL ROULETTE', `Stand at the ${this.stalls[0].name} stall - longer charm pays more, risk climbs`);
  }

  private paintRings() {
    for (let i = 0; i < this.stalls.length; i++) {
      const s = this.stalls[i];
      s.ring.setColor(!this.active ? s.color : i < this.next ? 0x3cdc5a : i === this.next ? 0xffd23f : 0x8a8a8a);
    }
  }

  private bankCurrent() {
    if (!this.active || this.next >= this.stalls.length || this.dwell < 1) return;
    const s = this.stalls[this.next];
    s.banked = 80 + 40 * this.dwell; // 120 for 1 s, growing 40/s - push your luck
    this.game.hud.toast(`BANKED ${s.name}`, `+${s.banked} dollars - ${this.next + 1}/4 stalls`);
    this.next++; this.dwell = 0; this.dwellFrac = 0;
    this.paintRings(); this.refreshOrbs();
    if (this.next >= this.stalls.length) this.winRun();
  }

  private guardCall() {
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.dwell = 0; this.dwellFrac = 0; this.cooldown = 3;
    try { this.game.wanted?.addHeat(15); } catch { /* heat optional */ }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.stalls[this.next]?.x ?? 1112, 1, this.stalls[this.next]?.z ?? 260) }); } catch { /* sound optional */ }
    this.game.hud.toast('GUARD CALLED', 'The owner spotted the charm -10 s, +15 heat, stall reset');
    this.refreshOrbs();
  }

  private winRun() {
    this.active = false;
    const pot = this.pot();
    this.game.bus.emit('mission', { kind: 'pass', id: 'sandpiper-stall-roulette' });
    this.game.bus.emit('cash', { amount: PAY.big + pot, reason: 'sandpiper stall roulette - four stalls charmed' });
    this.game.hud.toast('FOUR STALLS CHARMED', `+${PAY.big + pot} dollars (${PAY.big} bonus + ${pot} pot)`);
    try { this.runsDone++; localStorage.setItem('havocbay-stall-roulette', JSON.stringify({ runs: this.runsDone })); } catch { /* private mode */ }
    this.paintRings(); this.refreshOrbs();
  }

  private failRun(big: string, small: string) {
    if (!this.active) return;
    this.active = false;
    const pot = this.pot();
    if (pot > 0) this.game.bus.emit('cash', { amount: pot, reason: 'sandpiper stall roulette - banked pot' });
    this.game.bus.emit('mission', { kind: 'fail', id: 'sandpiper-stall-roulette' });
    this.game.hud.toast(big, pot > 0 ? `${small} - banked pot paid: +${pot} dollars` : small);
    this.paintRings(); this.refreshOrbs();
  }

  private updateShoppers(dt: number) {
    for (const sh of this.shoppers) {
      const [wx, wz] = SandpiperStallRoulette.WP[sh.wp];
      const dx = wx - sh.x, dz = wz - sh.z, d = Math.hypot(dx, dz);
      if (d < 1.2) { sh.wp = (sh.wp + 1) % SandpiperStallRoulette.WP.length; continue; }
      const speed = 1.2;
      sh.x += (dx / d) * speed * dt; sh.z += (dz / d) * speed * dt;
      sh.m.object.position.set(sh.x, this.ground(sh.x, sh.z), sh.z);
      sh.m.object.rotation.y = Math.atan2(dx, dz);
      if (sh.ready) { sh.m.locomote(speed); sh.m.update(dt); }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    const p = this.game.player;
    const onFoot = !this.game.dead && !p.vehicle;
    if (Math.hypot(cam.x - CX, cam.z - CZ) < 160) this.updateShoppers(Math.min(dt, 0.05));

    if (!this.active) {
      this.blip.x = 1112; this.blip.z = 256; this.blip.color = this.open() ? '#ffd23f' : '#8a8a8a';
      if (onFoot && this.open() && Math.hypot(p.position.x - 1112, p.position.z - 256) < 5) {
        (this.game as any).interact?.offer({
          id: 'stall-roulette-start', x: 1112, y: this.base + 1, z: 256, r: 5, priority: 4,
          label: `Start Stall Roulette - charm 4 stalls, ${PAY.big} dollars`,
          act: () => this.startRun(),
        });
        this.setHud(`STALL ROULETTE - 4 stalls, one guard - charmed rounds: ${this.runsDone}`);
      } else if (!this.open()) this.setHud('STALL ROULETTE runs 10:00-18:00');
      else this.setHud('');
      if (onFoot && this.open() && Math.hypot(p.position.x - 1112, p.position.z - 256) < 5) this.game.frameBlips.push(this.blip);
      return;
    }

    this.timeLeft -= Math.min(dt, 0.05);
    if (this.timeLeft <= 0) { this.failRun('OUT OF TIME', 'The green empties - banked stalls still paid'); return; }
    if (this.cooldown > 0) this.cooldown -= dt;

    const s = this.stalls[this.next];
    const near = onFoot && s && Math.hypot(p.position.x - s.x, p.position.z - s.z) < CHARM_R;
    if (s && !near && this.dwell >= 1) this.bankCurrent(); // step away = bank
    if (near && this.cooldown <= 0) {
      // 1 Hz charm check: payout grows, guard risk grows with dwell + stalls already charmed.
      this.dwellFrac += dt;
      if (this.dwellFrac >= 1) {
        this.dwellFrac = 0; this.dwell++;
        const risk = 0.05 + this.next * 0.04 + this.dwell * 0.025;
        if (Math.random() < risk) this.guardCall();
      }
    } else this.dwellFrac = 0;

    const mm = Math.floor(Math.max(0, this.timeLeft) / 60);
    const ss = String(Math.floor(Math.max(0, this.timeLeft) % 60)).padStart(2, '0');
    const unbanked = this.dwell >= 1 ? `+${80 + 40 * this.dwell}` : 'stand still';
    this.setHud(`${this.next}/4 charmed - ${s ? s.name : ''} ${unbanked} (step away to bank) - ${mm}:${ss} - pot ${this.pot()}`);
    this.blip.x = s.x; this.blip.z = s.z; this.blip.color = this.cooldown > 0 ? '#ff3a22' : '#ffd23f';
    this.game.frameBlips.push(this.blip);
  }

  busy() { return this.active; }

  debug() {
    const peds = (this.game as any).pedestrians?.peds;
    return {
      active: this.active, visible: this.group.visible, open: this.open(),
      next: this.next, dwell: this.dwell, cooldown: Math.round(this.cooldown * 10) / 10,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), pot: this.pot(),
      stalls: this.stalls.length, shoppers: this.shoppers.length,
      cityPeds: Array.isArray(peds) ? peds.length : 0, runsDone: this.runsDone,
    };
  }

  dispose() {
    this.disposed = true;
    for (const s of this.stalls) s.ring.remove();
    this.orbs?.dispose(); this.orbs = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.stalls.length = 0; this.shoppers.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).sandpiperStallRoulette;
  }
}
