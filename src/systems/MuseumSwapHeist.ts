import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -104, CZ = -965; // open hillside gallery (was open sea at 287, 831)
const NEAR = 300;
const RUN_S = 240;
const STALL = { x: -104, z: -959.5 };
const PAINTS: { x: number; z: number }[] = [
  { x: -118, z: -966.2 }, { x: -108, z: -966.2 }, { x: -98, z: -966.2 }, { x: -88, z: -966.2 },
];
const REAL_COLS = [0x9a5a2e, 0x2e6a9a, 0x9a2e5a, 0x4a9a3e];
const FAKE_COLS = [0xc9b98a, 0x9ab0c4, 0xc49ab0, 0xa8c49a];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);

type PaintState = 'real' | 'unsettled' | 'settled';
interface Visitor {
  model: CharacterModel;
  x: number; z: number; yaw: number; tx: number; tz: number;
  pauseT: number; speed: number; distracted: number;
}

export class MuseumSwapHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private paintBatch!: InstBatch;
  private ring!: InstHandle;
  private orb!: InstHandle;
  private myGeos: THREE.BufferGeometry[] = [];
  private visitors: Visitor[] = [];
  private states: PaintState[] = ['real', 'real', 'real', 'real'];
  private suspicion: number[] = [0, 0, 0, 0];
  private running = false;
  private briefing = false;
  private timeLeft = 0;
  private settledCount = 0;
  private notices = 0;
  private noticeAcc = 0;
  private ringIdx = -1;
  private flashT = 0;

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  constructor(private game: Game) {
    (game as any).museumSwapHeist = this;
    this.group.name = 'museum-swap-heist';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.makeVisitors();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private merged(parts: { w: number; h: number; d: number; x: number; y: number; z: number }[], mat: THREE.Material): void {
    const geos: THREE.BufferGeometry[] = [];
    for (const p of parts) {
      const g = new THREE.BoxGeometry(p.w, p.h, p.d).toNonIndexed();
      g.translate(p.x, p.y, p.z);
      geos.push(g);
    }
    const geo = mergeGeometries(geos, false);
    geos.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private paintMatrix(i: number, tilt: number): void {
    const p = PAINTS[i];
    _e.set(0, 0, tilt);
    _q.setFromEuler(_e);
    _v.set(p.x, this.gy(p.x, p.z) + 1.65 + (tilt ? -0.06 : 0), p.z);
    _m.compose(_v, _q, _s);
    this.paintBatch.setMatrixAt(i, _m);
  }

  private paintColor(i: number): void {
    const s = this.states[i];
    this.paintBatch.setColorAt(i, _c.setHex(s === 'real' ? REAL_COLS[i] : FAKE_COLS[i]));
  }

  private refreshPaints(): void {
    for (let i = 0; i < 4; i++) {
      this.paintMatrix(i, this.states[i] === 'unsettled' ? 0.09 : 0);
      this.paintColor(i);
    }
    const next = this.states.findIndex((s) => s !== 'settled');
    if (next >= 0 && next !== this.ringIdx) {
      this.ringIdx = next;
      this.ring.set(PAINTS[next].x, this.gy(PAINTS[next].x, PAINTS[next].z + 1.6) + 0.06, PAINTS[next].z + 1.6, 1.6);
      this.ring.setColor(this.states[next] === 'unsettled' ? 0xff5544 : 0xffd23f);
      this.ring.setVisible(true);
    } else if (next < 0) {
      this.ringIdx = -1;
      this.ring.setVisible(false);
    }
  }

  private build() {
    // One freestanding gallery panel per painting, each levelled on its own ground height.
    const wall: { w: number; h: number; d: number; x: number; y: number; z: number }[] = [];
    for (const p of PAINTS) {
      const gy = this.gy(p.x, p.z - 1.4);
      wall.push(
        { w: 11, h: 4.8, d: 0.5, x: p.x, y: gy + 2.4, z: p.z - 1.4 },
        { w: 11, h: 0.35, d: 1.4, x: p.x, y: gy + 4.95, z: p.z - 1.4 },
        { w: 11, h: 0.25, d: 1.2, x: p.x, y: gy + 0.12, z: p.z - 0.5 },
      );
    }
    this.merged(wall, mats.std({ color: 0xe8e0cc, roughness: 0.85 }));
    const frames: { w: number; h: number; d: number; x: number; y: number; z: number }[] = [];
    for (const p of PAINTS) {
      const gy = this.gy(p.x, p.z);
      frames.push(
        { w: 0.2, h: 2.4, d: 0.3, x: p.x - 1.1, y: gy + 1.65, z: p.z - 0.12 },
        { w: 0.2, h: 2.4, d: 0.3, x: p.x + 1.1, y: gy + 1.65, z: p.z - 0.12 },
        { w: 2.4, h: 0.2, d: 0.3, x: p.x, y: gy + 2.95, z: p.z - 0.12 },
        { w: 2.4, h: 0.2, d: 0.3, x: p.x, y: gy + 0.35, z: p.z - 0.12 },
        { w: 1.0, h: 0.14, d: 0.14, x: p.x, y: gy + 3.2, z: p.z - 0.08 },
      );
    }
    this.merged(frames, mats.std({ color: 0xc9a24b, roughness: 0.45, metalness: 0.7 }));
    this.paintBatch = inst.batch('box', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(2.0, 2.0, 0.14) });
    for (let i = 0; i < 4; i++) this.paintMatrix(i, 0), this.paintColor(i);
    this.ring = inst.add('ring', { x: CX, y: this.gy(CX, CZ + 1.6) + 0.06, z: CZ + 1.6, scale: 1.6, color: 0xffd23f, owner: this.group });
    this.orb = inst.add('orb', { x: CX, y: this.gy(CX, CZ) + 1.4, z: CZ, scale: 0.3, color: 0xffd23f, owner: this.group, visible: false });
    props.add(this.group, 'stall', { x: STALL.x, z: STALL.z, text: 'SWAP', color: 0xffd23f });
    props.add(this.group, 'neon', { x: CX, y: this.gy(CX, -965.8) + 4.4, z: -965.8, text: 'SWAP', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: -123, z: -962 });
    props.add(this.group, 'lamp', { x: -85, z: -962 });
    props.add(this.group, 'crates', { x: -127, z: -958, rotY: 0.3, color: 0xffd23f });
    props.add(this.group, 'barrels', { x: -81, z: -958 });
  }

  private makeVisitors() {
    const spots = [
      { x: -121, z: -963 }, { x: -110, z: -961.5 }, { x: -95, z: -963 }, { x: -85, z: -961.5 },
    ];
    spots.forEach((s, i) => {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.25 + i * 0.13));
      m.object.position.set(s.x, this.gy(s.x, s.z), s.z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.visitors.push({
        model: m, x: s.x, z: s.z, yaw: Math.PI, tx: -123 + i * 12, tz: -962.5, pauseT: 1 + i, speed: 1.4, distracted: 0,
      });
    });
  }

  private openNow(): boolean { const h = this.game.gfx.timeOfDay; return h >= 21 || h < 1; }
  busy() { return this.running; }
  start() { this.startHeist(); }

  private async startViaDialogue() {
    if (this.running || this.briefing) return;
    const dlg = (this.game as any).dialogue;
    if (!dlg || typeof dlg.play !== 'function') { this.startHeist(); return; }
    this.briefing = true;
    try {
      const pick = await dlg.play([
        { who: 'Vex', text: 'Four paintings, four fakes. Swap one, then settle its frame straight before a visitor stares too long. Distract anyone getting nosy at the stall.' },
        { who: 'player', text: 'What if they notice?', choice: [{ label: 'Take the swap', value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
      ]);
      if (!this.disposed && pick !== 'no') this.startHeist();
    } catch { if (!this.disposed) this.startHeist(); }
    this.briefing = false;
  }

  private startHeist() {
    if (this.running) return;
    this.running = true;
    this.timeLeft = RUN_S;
    this.settledCount = 0;
    this.notices = 0;
    this.noticeAcc = 0;
    this.states = ['real', 'real', 'real', 'real'];
    this.suspicion = [0, 0, 0, 0];
    this.refreshPaints();
    this.blip.x = PAINTS[0].x; this.blip.z = PAINTS[0].z;
    this.game.bus.emit('mission', { kind: 'start', id: 'museum-swap-heist', text: 'Swap 4 paintings, settle every frame' });
    this.game.hud.toast('MUSEUM SWAP HEIST', 'Swap, then settle the frame before a visitor notices. Spotted costs 10 seconds and 15 heat');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  stop(pass: boolean) {
    if (!this.running) return;
    this.running = false;
    this.orb.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'museum-swap-heist' });
  }

  private swap(i: number) {
    if (!this.running || this.states[i] !== 'real') return;
    this.states[i] = 'unsettled';
    this.suspicion[i] = 0;
    this.paintMatrix(i, 0.09);
    this.paintColor(i);
    this.refreshPaints();
    const p = PAINTS[i];
    this.orb.set(p.x, this.gy(p.x, p.z + 0.8) + 1.4, p.z + 0.8, 0.3);
    this.orb.setColor(0xff5544);
    this.orb.setVisible(true);
    this.flashT = 1.2;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'museum swap' });
    this.game.hud.toast(`SWAPPED ${i + 1}/4`, `+${PAY.job} dollars - settle the frame now, before a visitor looks`);
    this.blip.x = p.x; this.blip.z = p.z;
  }

  private settle(i: number) {
    if (!this.running || this.states[i] !== 'unsettled') return;
    this.states[i] = 'settled';
    this.suspicion[i] = 0;
    this.paintMatrix(i, 0);
    this.paintColor(i);
    this.refreshPaints();
    this.settledCount++;
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'museum-swap-heist', text: `Frame settled ${this.settledCount} of 4` });
    this.game.hud.toast(`FRAME SETTLED ${this.settledCount}/4`, this.settledCount >= 4 ? 'All four fakes look real' : 'That fake fools visitors now');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
    if (this.settledCount >= 4) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'museum swap heist' });
      this.game.hud.toast('MUSEUM SWAP COMPLETE', `All 4 fakes in place - bonus +${PAY.heist} dollars`);
      this.stop(true);
      return;
    }
    const next = this.states.findIndex((s) => s === 'real');
    if (next >= 0) { this.blip.x = PAINTS[next].x; this.blip.z = PAINTS[next].z; }
  }

  private distract(v: Visitor) {
    if (!this.running || v.distracted > 0) return;
    v.distracted = 6;
    v.tx = STALL.x; v.tz = STALL.z + 1.6;
    v.pauseT = 0;
    for (let i = 0; i < 4; i++) this.suspicion[i] = 0;
    this.game.hud.toast('VISITOR DISTRACTED', 'They are at the stall for 6 seconds - work a wall now');
  }

  private noticed(i: number) {
    this.notices++;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted?.addHeat?.(15); } catch { /* wanted optional */ }
    this.states[i] = 'real';
    this.suspicion[i] = 0;
    this.paintMatrix(i, 0);
    this.paintColor(i);
    this.refreshPaints();
    this.flashT = 0.8;
    this.game.hud.toast(`VISITOR NOTICED PAINTING ${i + 1}!`, '-10 seconds, +15 heat - the fake was pulled');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_002.ogg', { volume: 0.5 });
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'museum-swap-heist', text: `Visitor noticed painting ${i + 1}` });
  }

  private checkNotices() {
    const p = this.game.player.position;
    for (let i = 0; i < 4; i++) {
      if (this.states[i] !== 'unsettled') { this.suspicion[i] = 0; continue; }
      let watching = false;
      for (const v of this.visitors) {
        if (v.distracted > 0) continue;
        const dx = PAINTS[i].x - v.x, dz = PAINTS[i].z - v.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 8.5 || dist < 0.5) continue;
        const off = Math.atan2(dx, dz) - v.yaw;
        if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < 0.65) { watching = true; break; }
      }
      void p;
      if (watching) {
        this.suspicion[i]++;
        if (this.suspicion[i] >= 2) this.noticed(i);
      } else if (this.suspicion[i] > 0) this.suspicion[i]--;
    }
  }

  private moveVisitor(v: Visitor, dt: number, camDist: number) {
    v.distracted = Math.max(0, v.distracted - dt);
    let speed = 0;
    if (v.distracted > 0 && v.pauseT <= 0) {
      const dx = v.tx - v.x, dz = v.tz - v.z, d = Math.hypot(dx, dz);
      if (d < 1.2) { v.pauseT = 6; v.yaw = Math.atan2(STALL.x - v.x, STALL.z - v.z); }
      else {
        speed = 2.2;
        v.x += (dx / d) * speed * dt; v.z += (dz / d) * speed * dt;
        v.yaw = Math.atan2(dx, dz);
      }
    } else if (v.pauseT > 0) {
      v.pauseT -= dt;
      v.yaw += Math.sin(this.game.time * 0.7 + v.x * 0.3) * dt * 0.4;
      if (v.pauseT <= 0) {
        v.tx = -123 + Math.random() * 40; v.tz = -963.5 + Math.random() * 4.5;
      }
    } else {
      const dx = v.tx - v.x, dz = v.tz - v.z, d = Math.hypot(dx, dz);
      if (d < 1.2) {
        v.pauseT = 2.5 + Math.random() * 2.5;
        let best = 0, bd = 1e9;
        for (let i = 0; i < 4; i++) {
          const dd = (PAINTS[i].x - v.x) ** 2 + (PAINTS[i].z - v.z) ** 2;
          if (dd < bd) { bd = dd; best = i; }
        }
        v.yaw = Math.atan2(PAINTS[best].x - v.x, PAINTS[best].z - v.z);
      } else {
        speed = v.speed;
        v.x += (dx / d) * speed * dt; v.z += (dz / d) * speed * dt;
        v.yaw = Math.atan2(dx, dz);
      }
    }
    if (camDist < 120) {
      v.model.object.position.set(v.x, this.gy(v.x, v.z), v.z);
      v.model.object.rotation.y = v.yaw;
      v.model.locomote(speed);
      v.model.update(dt);
    }
  }

  private offer() {
    const p = this.game.player.position;
    if (this.game.dead || this.game.player.vehicle) return;
    const near = (x: number, z: number, r: number) => (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
    if (!this.running) {
      if (!near(CX, -961, 11)) return;
      if (!this.openNow()) {
        this.setHud('MUSEUM SWAP  21:00-01:00');
        (this.game as any).interact?.offer({
          id: 'museum-swap-closed', x: CX, y: this.gy(CX, -961) + 1, z: -961, r: 8, priority: 3,
          label: 'Museum Swap Heist - closed, opens 21:00',
          act: () => this.game.hud.toast('CLOSED', 'Museum Swap Heist runs 21:00-01:00'),
        });
        return;
      }
      this.setHud('');
      (this.game as any).interact?.offer({
        id: 'museum-swap-start', x: CX, y: this.gy(CX, -961) + 1, z: -961, r: 8, priority: 5,
        label: `Museum Swap Heist - 4 paintings, up to ${PAY.heist} dollars`,
        act: () => this.startViaDialogue(),
      });
      return;
    }
    for (let i = 0; i < 4; i++) {
      const pt = PAINTS[i];
      if (!near(pt.x, pt.z, 3.5)) continue;
      if (this.states[i] === 'real') {
        (this.game as any).interact?.offer({
          id: `museum-swap-${i}`, x: pt.x, y: this.gy(pt.x, pt.z) + 1, z: pt.z + 1, r: 3.5, priority: 5, hold: 1.5,
          label: `Swap painting ${i + 1} for a fake`,
          act: () => this.swap(i),
        });
      } else if (this.states[i] === 'unsettled') {
        (this.game as any).interact?.offer({
          id: `museum-settle-${i}`, x: pt.x, y: this.gy(pt.x, pt.z) + 1, z: pt.z + 1, r: 3.5, priority: 6, hold: 1.5,
          label: `Settle frame ${i + 1} straight`,
          act: () => this.settle(i),
        });
      }
    }
    for (const v of this.visitors) {
      if (v.distracted > 0) continue;
      if (near(v.x, v.z, 3.5)) {
        (this.game as any).interact?.offer({
          id: 'museum-distract', x: v.x, y: 1, z: v.z, r: 3.5, priority: 5,
          label: 'Distract the visitor to the stall',
          act: () => this.distract(v),
        });
      }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const camDist = Math.sqrt(dx * dx + dz * dz);
    for (const v of this.visitors) this.moveVisitor(v, dt, camDist);
    if (this.flashT > 0) {
      this.flashT -= dt;
      if (this.flashT <= 0) this.orb.setVisible(false);
    }
    if (!this.running) {
      if (!((this.game.player.position.x - CX) ** 2 + (this.game.player.position.z + 961) ** 2 < 121)) this.setHud('');
      this.offer();
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      this.timeLeft = 0;
      this.game.hud.toast('TIME UP', `${this.settledCount} of 4 frames settled`);
      this.stop(false);
      return;
    }
    this.noticeAcc += dt;
    if (this.noticeAcc >= 1) { this.noticeAcc = 0; this.checkNotices(); if (!this.running) return; }
    this.offer();
    const unsettled = this.states.filter((s) => s === 'unsettled').length;
    this.setHud(`MUSEUM SWAP  Settled ${this.settledCount}/4  Fakes out ${unsettled}  ${Math.ceil(this.timeLeft)}s  Noticed ${this.notices}  ${unsettled ? 'Settle a frame!' : 'Swap a painting'}`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, settled: this.settledCount,
      states: [...this.states], timeLeft: this.timeLeft, notices: this.notices,
      visitors: this.visitors.length, open: this.openNow(),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.paintBatch?.dispose();
    this.ring?.remove();
    this.orb?.remove();
    for (const g of this.myGeos) g.dispose();
    this.visitors.length = 0;
    this.hud?.remove();
    delete (this.game as any).museumSwapHeist;
  }
}
