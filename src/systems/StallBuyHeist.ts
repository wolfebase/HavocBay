import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';

const CX = 156, CZ = -902;
const NEAR = 300;
const RUN_SECS = 240;
const TRADE_N = 4;
const VIEW = 12, HALF = 0.5;
const ESCAPE_DIST = 35;
const _m = new THREE.Matrix4();
const _eye = new THREE.Vector3();
const _you = new THREE.Vector3();
const _col = new THREE.Color();

interface TradeRing { x: number; z: number; y: number; done: boolean }
interface Guard { model: CharacterModel; x: number; z: number; y: number; yaw: number; wp: number; alert: number; seeT: number; spotCd: number; cone: THREE.Mesh; coneMat: THREE.MeshBasicMaterial }

const RING_DEFS: Array<[number, number]> = [[6.5, -4], [-6.5, -4.5], [6, 6], [-6, 6]];
const GUARD_PATHS: Array<Array<[number, number]>> = [
  [[-9, -7], [0, -11], [9, -7], [9, -2]],
  [[-9, 7], [0, 11], [9, 7], [9, 2]],
];

function flatTint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

export class StallBuyHeist implements System {
  static anchor = { x: CX, z: CZ, r: 100 };
  private group = new THREE.Group();
  private guards: Guard[] = [];
  private rings: TradeRing[] = [];
  private ringBatch!: InstBatch;
  private boxMat = mats.unique({ color: 0x39424a, roughness: 0.35, metalness: 0.8, emissive: 0x2266aa, emissiveIntensity: 0.5 });
  private lid: THREE.Mesh | null = null;
  private lidMat = mats.unique({ color: 0x6b4a2a, roughness: 0.5, metalness: 0.4, emissive: 0x111111, emissiveIntensity: 0.2 });
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private startRing: ReturnType<typeof inst.add> | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'idle' | 'trade' | 'escape' = 'idle';
  private runT = 0;
  private trust = 0;
  private owned = false;
  private alerted = false;
  private watchT = 0;
  private completions = 0;
  private lastRingKey = '';
  private geoToDispose: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).stallBuyHeist = this;
    this.group.name = 'stall-buy-heist';
    this.game.gfx.scene.add(this.group);
    this.loadOwned();
    this.build();
    this.spawnGuards();
    this.startRing = inst.add('ring', { x: CX, y: this.gyAt(CX, CZ) + 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false); });
  }

  private gyAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 28.1;
  }

  private loadOwned() {
    try { this.owned = localStorage.getItem('havocbay-stall-buy-owned') === '1'; } catch { /* first run */ }
  }

  private saveOwned() {
    try { localStorage.setItem('havocbay-stall-buy-owned', this.owned ? '1' : '0'); } catch { /* private mode */ }
  }

  private build() {
    const gy = this.gyAt(CX, CZ);
    props.add(this.group, 'stall', { x: CX, y: gy, z: CZ, rotY: 0.35, text: 'NIGHT STALL', color: 0xffb02e });
    props.add(this.group, 'crates', { x: CX - 5, y: this.gyAt(CX - 5, CZ + 2), z: CZ + 2, rotY: 0.2 });
    props.add(this.group, 'crates', { x: CX + 5.5, y: this.gyAt(CX + 5.5, CZ - 5), z: CZ - 5, rotY: -0.3 });
    props.add(this.group, 'lamp', { x: CX - 8, y: this.gyAt(CX - 8, CZ - 6), z: CZ - 6 });
    props.add(this.group, 'lamp', { x: CX + 8.5, y: this.gyAt(CX + 8.5, CZ + 4), z: CZ + 4 });
    props.add(this.group, 'neon', { x: CX + 4.5, y: gy + 4.2, z: CZ - 4.5, rotY: Math.PI, text: 'BUY IT\nROB IT', color: 0xff3b8d });
    props.add(this.group, 'tent', { x: CX - 11, y: this.gyAt(CX - 11, CZ + 1), z: CZ + 1, rotY: 0.15, color: 0x2f8f5b });

    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(1.3, 0.8, 0.9); flatTint(body, 0x39424a); body.translate(CX + 1.2, gy + 0.4, CZ + 2.4); parts.push(body);
    const trim = new THREE.BoxGeometry(1.4, 0.12, 1.0); flatTint(trim, 0xffb02e); trim.translate(CX + 1.2, gy + 0.84, CZ + 2.4); parts.push(trim);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geoToDispose.push(geo);
      const box = new THREE.Mesh(geo, this.boxMat);
      box.castShadow = false; box.receiveShadow = true; box.matrixAutoUpdate = false; box.updateMatrix();
      box.name = 'strongbox'; box.userData.noBatch = true;
      this.group.add(box);
    }
    const lidGeo = new THREE.BoxGeometry(1.35, 0.14, 0.95);
    this.geoToDispose.push(lidGeo);
    this.lid = new THREE.Mesh(lidGeo, this.lidMat);
    this.lid.position.set(CX + 1.2, gy + 0.92, CZ + 2.4);
    this.lid.castShadow = false; this.lid.userData.noBatch = true;
    this.group.add(this.lid);

    this.ringBatch = inst.batch('ring', TRADE_N, { owner: this.group, base: new THREE.Matrix4().makeScale(1.6, 1.6, 1.6), color: 0xffd23f });
    for (let i = 0; i < TRADE_N; i++) {
      const [dx, dz] = RING_DEFS[i];
      const x = CX + dx, z = CZ + dz, y = this.gyAt(x, z);
      this.rings.push({ x, z, y, done: false });
      _m.makeTranslation(x, y + 0.06, z);
      this.ringBatch.setMatrixAt(i, _m);
      this.ringBatch.setColorAt(i, _col.setHex(0xffd23f));
    }
    this.ringBatch.instanceMatrix.needsUpdate = true;
    this.ringBatch.instanceColor.needsUpdate = true;
    this.refreshRings();
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 && h < 24; }

  private addHeat(h: number) {
    try { const w = (this.game as any).wanted ?? this.game.wanted; if (w && typeof w.addHeat === 'function') w.addHeat(h); } catch { /* toast-only */ }
  }

  private sound(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.55, position: new THREE.Vector3(x, 1.5, z) }); } catch { /* no audio */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private refreshRings() {
    const key = `${this.phase}|${this.trust}|${this.active}`;
    if (key === this.lastRingKey) return;
    this.lastRingKey = key;
    for (let i = 0; i < this.rings.length; i++) {
      this.ringBatch.setColorAt(i, _col.setHex(!this.active ? 0x555555 : this.rings[i].done ? 0x39e65a : i === this.trust ? 0xffd23f : 0x888888));
    }
    this.ringBatch.instanceColor.needsUpdate = true;
    this.ringBatch.visible = true;
  }

  private buyStall() {
    if (this.active || this.disposed || this.game.player.vehicle) return;
    if (!this.inHours()) { this.game.hud.toast('NIGHT STALL CLOSED', 'The field opens 19:00 to 24:00'); return; }
    if (!this.owned && !charge(this.game, PAY.job, 'night stall purchase')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.job} dollars needed to buy the stall`); return;
    }
    this.beginHeist();
  }

  start() {
    if (!this.active && !this.disposed) this.beginHeist();
  }

  stop() { this.end(false); }

  private beginHeist() {
    if (this.active || this.disposed) return;
    this.active = true; this.phase = 'trade'; this.runT = RUN_SECS; this.trust = 0; this.alerted = false; this.watchT = 0;
    for (const r of this.rings) r.done = false;
    for (const g of this.guards) { g.alert = 0; g.spotCd = 0; }
    if (this.lid) { this.lid.rotation.set(0, 0, 0); this.lid.position.y = this.gyAt(CX + 1.2, CZ + 2.4) + 0.92; }
    this.boxMat.emissive.setHex(0x2266aa); this.boxMat.emissiveIntensity = 0.5;
    this.game.bus.emit('mission', { kind: 'start', id: 'stall-buy-heist', text: this.owned ? 'Trade 4 rings, then crack the strongbox' : 'Bought the stall - trade 4 rings to earn trust' });
    this.game.hud.toast(this.owned ? 'YOUR STALL, AGAIN' : 'STALL YOURS - FOR NOW', 'Trade at the glowing rings, then crack the strongbox');
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', CX, CZ);
    this.refreshRings();
  }

  private doTrade(i: number) {
    if (!this.active || this.phase !== 'trade') return;
    const r = this.rings[i];
    if (!r || r.done || i !== this.trust) return;
    if (this.watchT > 0 || this.guards.some((g) => g.alert > 0.3)) {
      const lost = takeUpTo(this.game, PAY.petty, 'failed stall trade');
      this.game.hud.toast('TRADE WENT WRONG', `A guard was watching - lost ${lost} dollars`);
      this.game.bus.emit('crime', { kind: 'stall-buy-bad-trade', heat: 0, position: this.game.player.position.clone() });
      this.sound('/assets/audio/kenney-impact-sounds/thud_001.ogg', r.x, r.z);
      this.watchT = 0;
      return;
    }
    r.done = true; this.trust++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'night stall trade' });
    this.game.hud.toast(`TRADE ${this.trust}/4`, `+${PAY.petty} dollars - guards trust you more`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', r.x, r.z);
    if (this.trust >= TRADE_N) {
      this.game.hud.toast('TRUST EARNED', 'Crack the strongbox under the stall - hold at the stall');
    }
    this.refreshRings();
  }

  private crackStrongbox() {
    if (!this.active || this.phase !== 'trade' || this.trust < TRADE_N) return;
    this.phase = 'escape';
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'stall strongbox' });
    this.game.bus.emit('crime', { kind: 'stall-strongbox', heat: 0, position: this.game.player.position.clone() });
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'stall-buy-heist', text: 'Escape 35 m from the stall' });
    this.game.hud.toast('STRONGBOX CRACKED', `+${PAY.heist} dollars - run 35 m away, stay unseen for a bonus`);
    this.sound('/assets/audio/kenney-impact-sounds/thud_002.ogg', CX, CZ);
    if (this.lid) this.lid.rotation.z = -1.9;
    this.boxMat.emissive.setHex(0x22aa44); this.boxMat.emissiveIntensity = 1.1;
    this.refreshRings();
  }

  private spawnGuards() {
    this.dropGuards();
    for (let i = 0; i < 2; i++) {
      const start = GUARD_PATHS[i][0];
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', i === 1, () => 0.31 + i * 0.17));
      m.object.position.set(CX + start[0], this.gyAt(CX + start[0], CZ + start[1]), CZ + start[1]);
      m.whenReady.then(() => { if (!this.disposed) m.play('walk', 0); }).catch(() => {});
      this.group.add(m.object);
      const coneGeo = new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
      const coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
      const cone = new THREE.Mesh(coneGeo, coneMat);
      cone.position.set(CX + start[0], this.gyAt(CX + start[0], CZ + start[1]) + 0.08, CZ + start[1]);
      cone.castShadow = false; cone.userData.noBatch = true;
      this.group.add(cone);
      this.geoToDispose.push(coneGeo);
      this.guards.push({ model: m, x: CX + start[0], z: CZ + start[1], y: this.gyAt(CX + start[0], CZ + start[1]), yaw: 0, wp: 1, alert: 0, seeT: 0, spotCd: 0, cone, coneMat });
    }
  }

  private dropGuards() {
    for (const g of this.guards) {
      this.group.remove(g.model.object);
      this.group.remove(g.cone);
      g.coneMat.dispose();
    }
    this.guards.length = 0;
  }

  private stepGuard(g: Guard, dt: number, gi: number) {
    const path = GUARD_PATHS[gi % GUARD_PATHS.length];
    const w = path[g.wp % path.length];
    const wx = CX + w[0], wz = CZ + w[1];
    const dx = wx - g.x, dz = wz - g.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 1.4) {
      const step = Math.min(dist, 2.8 * dt);
      g.x += (dx / dist) * step; g.z += (dz / dist) * step;
      g.yaw = Math.atan2(dx, dz);
      g.model.locomote(2.8);
    } else { g.wp = (g.wp + 1) % path.length; g.y = this.gyAt(g.x, g.z); }
    g.model.object.position.set(g.x, g.y, g.z);
    g.model.object.rotation.y = g.yaw;
    g.model.update(dt);
    g.cone.position.set(g.x, g.y + 0.08, g.z);
    g.cone.rotation.y = g.yaw;
    g.seeT -= dt;
    const p = this.game.player.position;
    const pdx = p.x - g.x, pdz = p.z - g.z;
    const pdist = Math.hypot(pdx, pdz);
    if (g.seeT <= 0 && pdist < VIEW && pdist > 0.5 && !this.game.player.vehicle) {
      g.seeT = 0.2;
      const off = Math.atan2(pdx, pdz) - g.yaw;
      const inCone = Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
      if (inCone && los(this.game, _eye.set(g.x, g.y + 1.6, g.z), _you.set(p.x, p.y + 0.6, p.z))) {
        g.alert = Math.min(1, g.alert + 0.34);
        if (this.active) this.watchT = 1.5;
      } else g.alert = Math.max(0, g.alert - 0.34);
    } else g.alert = Math.max(0, g.alert - dt * 0.25);
    g.coneMat.color.setHex(g.alert > 0.6 ? 0xff4433 : g.alert > 0.05 ? 0xffc833 : 0x66ff99);
    if (g.spotCd > 0) g.spotCd -= dt;
    if (this.active && g.alert >= 1 && g.spotCd <= 0) {
      g.spotCd = 8; g.alert = 0.4; this.alerted = true;
      this.addHeat(40);
      this.game.hud.toast('GUARD SPOTTED YOU!', '+40 heat - the clean bonus is gone');
      this.game.bus.emit('crime', { kind: 'stall-buy-spotted', heat: 40, position: p.clone() });
      this.sound('/assets/audio/kenney-impact-sounds/thud_002.ogg', g.x, g.z);
    }
  }

  private end(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.phase = 'idle'; this.runT = 0; this.trust = 0; this.watchT = 0;
    for (const r of this.rings) r.done = false;
    this.setHud('');
    if (ok) {
      this.completions++;
      if (!this.alerted) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'stall heist clean escape' });
        this.game.hud.toast('CLEAN ESCAPE', `+${PAY.score} dollars - the stall stays yours`);
      } else {
        this.game.hud.toast('ESCAPED', 'The stall stays yours - heat still on you');
      }
      this.owned = true; this.saveOwned();
      this.game.bus.emit('mission', { kind: 'pass', id: 'stall-buy-heist' });
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', CX, CZ);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'stall-buy-heist' });
      this.game.hud.toast('HEIST FAILED', this.owned ? 'Your stall is still yours - trade again' : 'The stall went back on the market');
    }
    this.refreshRings();
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, phase: this.phase, trust: this.trust, owned: this.owned, alerted: this.alerted, timeLeft: Math.max(0, Math.round(this.runT)), guards: this.guards.length, completions: this.completions, stall: `${CX},${CZ}` };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.dropGuards();
    this.startRing?.remove();
    this.ringBatch.dispose();
    this.boxMat.dispose();
    this.lidMat.dispose();
    this.setHud('');
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geoToDispose) g.dispose();
    delete (this.game as any).stallBuyHeist;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    const atStall = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 20.25;

    for (let i = 0; i < this.guards.length; i++) this.stepGuard(this.guards[i], d, i);
    if (this.watchT > 0) this.watchT -= d;

    if (!this.active) {
      this.startRing?.setVisible(this.inHours() && onFoot && atStall);
      this.refreshRings();
      if (this.inHours() && onFoot && atStall && interact?.offer) {
        interact.offer({
          id: 'stall-buy-heist-buy', x: CX, y: this.gyAt(CX, CZ) + 1, z: CZ, r: 4.5, priority: 5, hold: 1,
          label: this.owned ? 'Work your stall - trade and crack the strongbox' : `Buy the night stall - ${PAY.job} dollars`,
          act: () => this.buyStall(),
        });
      }
      this.setHud(atStall && !this.inHours() ? 'Night stall opens 19:00' : '');
      return;
    }

    this.startRing?.setVisible(false);
    this.runT -= d;
    if (this.runT <= 0) { this.runT = 0; this.end(false); return; }

    if (this.phase === 'trade') {
      const next = this.rings[this.trust];
      if (next) {
        this.blip.x = next.x; this.blip.z = next.z; this.blip.color = '#ffd23f';
        this.game.frameBlips.push(this.blip);
        if (onFoot && interact?.offer && (p.x - next.x) ** 2 + (p.z - next.z) ** 2 < 12.25) {
          interact.offer({ id: `stall-buy-trade-${this.trust}`, x: next.x, y: next.y + 1, z: next.z, r: 3.5, priority: 7, hold: 1.2, label: `Trade - build trust ${this.trust}/4`, act: () => this.doTrade(this.trust) });
        }
      }
      if (this.trust >= TRADE_N && onFoot && interact?.offer && atStall) {
        interact.offer({ id: 'stall-buy-strongbox', x: CX, y: this.gyAt(CX, CZ) + 1, z: CZ, r: 3.5, priority: 8, hold: 2.2, label: 'Crack the strongbox - hold', act: () => this.crackStrongbox() });
      }
      const mm = Math.floor(Math.max(0, this.runT) / 60), ss = Math.floor(Math.max(0, this.runT) % 60);
      this.setHud(this.trust >= TRADE_N ? `TRUST EARNED - crack the strongbox - ${mm}:${ss < 10 ? '0' : ''}${ss}` : `STALL TRUST ${this.trust}/4 - ${mm}:${ss < 10 ? '0' : ''}${ss} - trade at the ring`);
    } else {
      this.blip.x = CX + 38; this.blip.z = CZ; this.blip.color = this.alerted ? '#ff5533' : '#39e65a';
      this.game.frameBlips.push(this.blip);
      const dist = Math.hypot(p.x - CX, p.z - CZ);
      const mm = Math.floor(Math.max(0, this.runT) / 60), ss = Math.floor(Math.max(0, this.runT) % 60);
      this.setHud(`ESCAPE - ${Math.max(0, Math.ceil(ESCAPE_DIST - dist))} m to go - ${mm}:${ss < 10 ? '0' : ''}${ss}${this.alerted ? '' : ' - stay unseen'}`);
      if (dist >= ESCAPE_DIST) this.end(true);
    }
  }
}
