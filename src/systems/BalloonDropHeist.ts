import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -35, CZ = -1194, NEAR = 300;
const DURATION = 360, NEED = 4, HIT_R = 3.5, FALL_T = 3.0;
const TARGETS = [{ x: -22, z: -14 }, { x: -8, z: 10 }, { x: 8, z: -12 }, { x: 22, z: 8 }];
const DITCHES = [{ x: -15, z: 17 }, { x: 0, z: 21 }, { x: 15, z: 17 }];
interface Bag { slot: number; x: number; y: number; z: number; t: number; sx: number; sy: number; sz: number; done: boolean }

export class BalloonDropHeist implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private balloon = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private targetRings: InstHandle[] = [];
  private ditchRings: InstHandle[] = [];
  private predict: InstHandle;
  private bags: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ffcc33', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private elapsed = 0; private hits = 0; private idx = 0;
  private bx = CX; private bz = CZ; private by = 70; private phase = 0;
  private wx = 2.2; private wz = 1.0; private windAcc = 0;
  private fall: Bag | null = null;
  private landed: Bag[] = [];
  private slot = 0;
  private gy = 33.8;

  constructor(private game: Game) {
    (game as any).balloonDropHeist = this;
    this.group.name = 'balloon-drop-heist';
    this.game.gfx.scene.add(this.group);
    this.gy = this.game.city?.heightAt?.(CX, CZ) ?? 33.8;
    this.buildStatic();
    this.buildBalloon();
    this.predict = inst.add('ring', { x: CX, y: this.gy + 0.1, z: CZ, scale: 3, color: 0xffcc33, owner: this.group, visible: false });
    this.bags = inst.batch('box', 8, { owner: this.group, base: new THREE.Matrix4().makeScale(0.9, 0.9, 0.9) });
    this.bags.count = 0;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private ground(x: number, z: number) { return this.game.city?.heightAt?.(x, z) ?? this.gy; }

  private buildStatic() {
    const sx = CX + 12, sz = CZ; // 12 m east of anchor, off the ridge track
    props.add(this.group, 'gantry', { x: sx, y: this.ground(sx, sz), z: sz, rotY: Math.PI / 2, text: 'BALLOON DROP', color: 0xff8c1a });
    props.add(this.group, 'neon', { x: sx, y: this.ground(sx, sz) + 4.2, z: sz + 5.8, text: 'DROP', color: 0xff3b30 });
    props.add(this.group, 'crates', { x: CX - 2, y: this.ground(CX - 2, CZ + 7), z: CZ + 7, rotY: 0.4, color: 0xd8a24a });
    props.add(this.group, 'barrels', { x: CX + 4, y: this.ground(CX + 4, CZ - 7), z: CZ - 7, color: 0x2f8f5b });
    props.add(this.group, 'lamp', { x: CX - 9, y: this.ground(CX - 9, CZ - 5), z: CZ - 5 });
    for (const t of TARGETS) this.targetRings.push(inst.add('ring', { x: CX + t.x, y: this.ground(CX + t.x, CZ + t.z) + 0.08, z: CZ + t.z, scale: 4.5, color: 0xffd23f, owner: this.group }));
    for (const d of DITCHES) {
      const y = this.ground(CX + d.x, CZ + d.z);
      this.ditchRings.push(inst.add('ring', { x: CX + d.x, y: y + 0.08, z: CZ + d.z, scale: 5, color: 0xff5533, owner: this.group }));
      inst.add('shadow', { x: CX + d.x, y: y + 0.05, z: CZ + d.z, scale: 4.2, color: 0x000000, owner: this.group });
    }
  }

  private buildBalloon() {
    const env = new THREE.SphereGeometry(5, 20, 14); this.geos.push(env);
    const envelope = new THREE.Mesh(env, mats.std({ color: 0xe83a2a, roughness: 0.55 }));
    envelope.scale.set(1, 1.15, 1); envelope.castShadow = false;
    const basketGeo = new THREE.BoxGeometry(1.5, 1.3, 1.5); this.geos.push(basketGeo);
    const basket = new THREE.Mesh(basketGeo, mats.std({ color: 0x8a5a3a, roughness: 0.85 }));
    basket.position.y = -7.6; basket.castShadow = false;
    this.balloon.add(envelope, basket);
    const ropeGeo = new THREE.CylinderGeometry(0.045, 0.045, 3.4, 5); this.geos.push(ropeGeo);
    for (const [rx, rz] of [[0.65, 0.65], [-0.65, 0.65], [0.65, -0.65], [-0.65, -0.65]] as const) {
      const r = new THREE.Mesh(ropeGeo, mats.std({ color: 0x333333, roughness: 0.7 }));
      r.position.set(rx, -5.6, rz); r.castShadow = false; this.balloon.add(r);
    }
    this.balloon.position.set(CX, this.gy + 34, CZ);
    this.group.add(this.balloon);
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 16; }

  start() { this.startHeist(true); }

  private startHeist(force = false) {
    if (this.active) return;
    if (!force && !this.open()) { this.game.hud.toast('BALLOON DROP', 'Heist hours 10:00-16:00'); return; }
    this.active = true; this.elapsed = 0; this.hits = 0; this.idx = 0; this.fall = null; this.landed.length = 0; this.slot = 0;
    this.bags.count = 0;
    this.targetRings.forEach((r, i) => r.setColor(i === 0 ? 0x3cdc5a : 0xffd23f));
    this.sampleWind();
    this.game.bus.emit('mission', { kind: 'start', id: 'balloon-drop-heist', text: 'Drop 4 bags on the drift line' });
    this.game.hud.toast('BALLOON DROP HEIST', `Drop ${NEED} bags on target in ${DURATION / 60} minutes`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 2, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.fall = null; this.predict.setVisible(false); this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'balloon-drop-heist' });
  }

  busy() { return this.active; }

  private sampleWind() {
    const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    if (w && isFinite(w.x + w.z)) { const s = Math.hypot(w.x, w.z); if (s > 0.2) { this.wx = w.x; this.wz = w.z; return; } }
    const a = 0.6 + Math.sin(this.game.time * 0.045) * 0.5, sp = 2.6 + Math.sin(this.game.time * 0.013) * 0.9;
    this.wx = Math.cos(a) * sp; this.wz = Math.sin(a) * sp;
  }

  private predictLanding() {
    // basket rides ~7.6 m below the envelope origin
    return { x: this.bx + this.wx * FALL_T, z: this.bz + this.wz * FALL_T };
  }

  private status() {
    if (!this.active) return 'idle';
    const p = this.predictLanding();
    const t = TARGETS[this.idx];
    if (t && (p.x - (CX + t.x)) ** 2 + (p.z - (CZ + t.z)) ** 2 < HIT_R * HIT_R) return 'target';
    for (const d of DITCHES) if ((p.x - (CX + d.x)) ** 2 + (p.z - (CZ + d.z)) ** 2 < 25) return 'ditch';
    return 'off';
  }

  private dropBag() {
    if (!this.active || this.fall) return;
    const p = this.predictLanding();
    const slot = this.slot % 8; this.slot++;
    this.fall = { slot, x: this.bx, y: this.by - 7.6, z: this.bz, t: 0, sx: p.x, sy: this.ground(p.x, p.z) + 0.5, sz: p.z, done: false };
    this.bags.count = Math.max(this.bags.count, slot + 1);
    this.bags.handles[slot].setColor(0x9a6a2a);
  }

  private landBag(b: Bag) {
    this.fall = null; this.landed.push(b);
    const st = this.statusAt(b.sx, b.sz);
    if (st === 'target') {
      this.hits++; this.idx++;
      this.targetRings[this.idx - 1]?.setColor(0x3cdc5a);
      this.game.hud.toast('BAG ON TARGET', `${this.hits}/${NEED} delivered`);
      if (this.hits >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.heist, reason: 'balloon drop heist' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'balloon-drop-heist' });
        this.game.hud.toast('HEIST COMPLETE', `+${PAY.heist} dollars - no ditches`);
        this.active = false; this.predict.setVisible(false); this.setHud('');
        return;
      }
    } else if (st === 'ditch') {
      this.game.wanted?.addHeat(10);
      this.game.hud.toast('DITCH DROP', 'Heat +10 - the bag is mud');
    } else {
      this.elapsed += 10;
      this.game.hud.toast('DRIFT MISS', 'Bag lost - 10 seconds');
    }
  }

  private statusAt(x: number, z: number) {
    const t = TARGETS[this.idx];
    if (t && (x - (CX + t.x)) ** 2 + (z - (CZ + t.z)) ** 2 < HIT_R * HIT_R) return 'target';
    for (const d of DITCHES) if ((x - (CX + d.x)) ** 2 + (z - (CZ + d.z)) ** 2 < 25) return 'ditch';
    return 'off';
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    // 1 Hz wind snapshot, heist only (idle balloon uses the last snapshot / a slow veer)
    this.windAcc += d;
    if (this.windAcc >= 1) { this.windAcc = 0; if (this.active) this.sampleWind(); }
    // balloon drifts with wind plus a slow patrol loop around the anchor
    this.phase += d * 0.07;
    const tx = CX + Math.cos(this.phase) * 26 + this.wx * 3;
    const tz = CZ + Math.sin(this.phase) * 22 + this.wz * 3;
    this.bx += (tx - this.bx) * Math.min(1, d * 0.35);
    this.bz += (tz - this.bz) * Math.min(1, d * 0.35);
    this.by = this.gy + 34 + Math.sin(this.game.time * 0.6) * 0.8;
    this.balloon.position.set(this.bx, this.by, this.bz);
    this.balloon.rotation.z = Math.max(-0.12, Math.min(0.12, -this.wx * 0.03));
    if (!this.active) {
      if (this.open()) this.game.frameBlips.push(this.blip);
      const p = this.game.player?.position;
      if (p && !this.game.player.vehicle && !this.game.dead && (p.x - (CX + 12)) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({ id: 'balloon-drop-start', x: CX + 12, y: this.gy + 1, z: CZ, r: 6, priority: 3, label: `Start balloon drop - ${PAY.heist} dollars`, act: () => this.startHeist() });
      }
      return;
    }
    this.elapsed += d;
    const left = Math.max(0, DURATION - this.elapsed);
    if (left <= 0) {
      this.game.hud.toast('TIME UP', `Only ${this.hits}/${NEED} bags on target`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'balloon-drop-heist' });
      this.stop(); return;
    }
    const st = this.status();
    const p = this.predictLanding();
    this.predict.set(p.x, this.ground(p.x, p.z) + 0.12, p.z, 3);
    this.predict.setColor(st === 'target' ? 0x3cdc5a : st === 'ditch' ? 0xff3322 : 0xffcc33);
    this.predict.setVisible(true);
    this.blip.x = CX + TARGETS[this.idx].x; this.blip.z = CZ + TARGETS[this.idx].z;
    this.game.frameBlips.push(this.blip);
    const mm = Math.floor(left / 60), ss = Math.floor(left % 60);
    this.setHud(`BALLOON DROP ${this.hits}/${NEED} - ${mm}:${ss < 10 ? '0' : ''}${ss} - ${st === 'target' ? 'DROP NOW' : st === 'ditch' ? 'DITCH - WAIT' : 'WAIT FOR LINE'}`);
    const pl = this.game.player?.position;
    if (pl && !this.game.player.vehicle && !this.game.dead && (pl.x - (CX + 12)) ** 2 + (pl.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({ id: 'balloon-drop-bag', x: CX + 12, y: this.gy + 1, z: CZ, r: 6, priority: 3, label: this.fall ? 'Bag falling...' : st === 'target' ? 'DROP BAG - ON TARGET' : st === 'ditch' ? 'DROP BAG - DITCH!' : 'Drop bag - off the line', act: () => this.dropBag() });
    }
    if (this.fall) {
      const b = this.fall; b.t += d;
      const k = Math.min(1, b.t / FALL_T);
      const fx = b.x + (b.sx - b.x) * k;
      const fz = b.z + (b.sz - b.z) * k;
      const fy = b.y + (b.sy - b.y) * k * k;
      this.bags.handles[b.slot].set(fx, fy, fz, 0.9);
      if (k >= 1) this.landBag(b);
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, hits: this.hits, need: NEED, remaining: this.active ? Math.max(0, DURATION - this.elapsed) : 0, wind: [Math.round(this.wx * 10) / 10, Math.round(this.wz * 10) / 10], balloon: [Math.round(this.bx), Math.round(this.bz)] };
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.fall = null;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const r of this.targetRings) r.remove();
    for (const r of this.ditchRings) r.remove();
    this.predict.remove();
    for (const h of this.bags.handles) h.remove();
    this.hud?.remove();
    delete (this.game as any).balloonDropHeist;
  }
}
