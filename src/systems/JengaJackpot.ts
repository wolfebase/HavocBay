import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -153, CZ = -277;      // tower row: 11 m east of the road, on the sidewalk lot
const TX = -153;                  // tower row: 11 m east of the road, on the sidewalk lot
const NEAR = 300;
const RUN_S = 240;
const LAYERS = 12;
const BLOCK_H = 0.35;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _col = new THREE.Color();
const TOWER_Z = [-267, -277, -287, -297];

interface Tower {
  x: number; z: number;
  left: number;          // blocks still standing
  pot: number;           // unbanked pull winnings
  leanX: number; leanZ: number; // degrees
  done: boolean;
  fallT: number;         // >= 0 while toppling (-1 = standing)
  tossT: number; tossX: number; tossY: number; tossZ: number; tossYaw: number;
}

export class JengaJackpot implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private phase: 'idle' | 'run' = 'idle';
  private runT = 0;
  private idx = 0;
  private towers: Tower[] = [];
  private blocks: InstBatch | null = null;
  private tosses: InstBatch | null = null;
  private rings: InstHandle[] = [];
  private blip: Blip = { x: TX, z: TOWER_Z[0]!, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private acc = 0;

  constructor(private game: Game) {
    (game as any).jengaJackpot = this;
    this.group.name = 'jenga-jackpot';
    this.group.userData.hero = true;
    this.game.gfx.scene.add(this.group);
    this.build();
    for (const z of TOWER_Z) {
      this.towers.push({ x: TX, z, left: LAYERS, pot: 0, leanX: 0, leanZ: 0, done: false, fallT: -1, tossT: 0, tossX: 0, tossY: 0, tossZ: 0, tossYaw: 0 });
      this.rings.push(inst.add('ring', { x: TX, y: 0.06, z, scale: 2.2, color: 0xffd23f, owner: this.group }));
    }
    this.blocks = inst.batch('box', TOWER_Z.length * LAYERS, { owner: this.group });
    this.tosses = inst.batch('box', TOWER_Z.length, { owner: this.group });
    this.refreshBlocks(true);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    props.add(this.group, 'neon', { x: -152.5, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'PULL', color: 0xff3b8d });
    props.add(this.group, 'desk', { x: -153, z: CZ, rotY: -Math.PI / 2, text: 'JENGA' });
    props.add(this.group, 'stall', { x: -147, z: -258, rotY: -Math.PI / 2, text: 'PULL GAMES', color: 0xffd23f });
    props.add(this.group, 'crates', { x: TX, z: -257, rotY: 0.3 });
    props.add(this.group, 'crates', { x: TX, z: -307, rotY: -0.25 });
    props.add(this.group, 'lamp', { x: -153, z: -287 });
    props.add(this.group, 'floodlight', { x: -153, z: -267, rotY: -Math.PI / 2 });
    for (const z of TOWER_Z) props.add(this.group, 'pallets', { x: TX, z, rotY: 0.12 });
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 20; }

  start() { this.begin(true); }

  private begin(force: boolean) {
    if (this.phase !== 'idle' || this.disposed || this.game.dead) return;
    if (!force && !this.openHours()) { this.game.hud.toast('JENGA CLOSED', 'The towers stand 12:00 to 20:00'); return; }
    for (const t of this.towers) { t.left = LAYERS; t.pot = 0; t.leanX = 0; t.leanZ = 0; t.done = false; t.fallT = -1; t.tossT = 0; }
    this.idx = 0; this.runT = RUN_S; this.acc = 0; this.phase = 'run';
    this.refreshBlocks(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'jenga-jackpot', text: 'Pull 4 towers down block by block - a wobble over 20 degrees drops the pot' });
    this.game.hud.toast('JENGA JACKPOT', 'Pull the top block - higher pulls pay more, creep or collapse');
  }

  stop() {
    if (this.phase !== 'idle') this.game.bus.emit('mission', { kind: 'abandon', id: 'jenga-jackpot' });
    this.phase = 'idle';
    for (const t of this.towers) { t.left = LAYERS; t.pot = 0; t.leanX = 0; t.leanZ = 0; t.done = false; t.fallT = -1; t.tossT = 0; }
    this.refreshBlocks(true);
    this.setHud('');
  }

  busy(): boolean { return this.phase === 'run'; }

  private current(): Tower | null { return this.towers[this.idx] ?? null; }

  private pull() {
    const t = this.current();
    if (this.phase !== 'run' || !t || t.done || t.fallT >= 0 || t.left <= 0) return;
    const layer = t.left - 1;
    t.left--;
    t.pot += 6 + layer * 3;                       // higher block, bigger payout
    // Greed wobbles: the faster you pull, the more the tower leans.
    t.leanX += (Math.random() - 0.5) * 7 + t.leanX * 0.12;
    t.leanZ += (Math.random() - 0.5) * 7 + t.leanZ * 0.12;
    t.tossT = 0.9; t.tossX = t.x + 1.4; t.tossY = layer * BLOCK_H + 0.4; t.tossZ = t.z; t.tossYaw = Math.random() * 3;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.4, position: new THREE.Vector3(t.x, 1, t.z) });
    if (t.left <= 0) this.clearTower(t);
    this.refreshBlocks(true);
  }

  private clearTower(t: Tower) {
    t.done = true;
    const bank = t.pot + PAY.job;
    this.game.bus.emit('cash', { amount: bank, reason: 'jenga tower cleared' });
    this.game.hud.toast('TOWER CLEARED', `+${bank} dollars - pot plus ${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(t.x, 1, t.z) });
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'jenga-jackpot', text: `Tower ${this.idx + 1} of 4 cleared` });
    if (this.towers.every((o) => o.done)) {
      this.phase = 'idle';
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'jenga jackpot gig' });
      this.game.hud.toast('JACKPOT BANKED', `All 4 towers - gig bonus +${PAY.gig} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'jenga-jackpot' });
      this.setHud('');
      return;
    }
    do { this.idx++; } while (this.towers[this.idx]?.done && this.idx < this.towers.length - 1);
    this.idx = this.towers.findIndex((o) => !o.done);
  }

  private collapse(t: Tower) {
    t.fallT = 0;
    const lost = t.pot;
    t.pot = 0; t.left = 0;
    this.runT = Math.max(0, this.runT - 10);
    try { this.game.wanted?.addHeat(10); } catch { /* heat optional */ }
    this.game.hud.toast('COLLAPSE', `Pot of ${lost} dollars dropped - minus 10 seconds, heat up`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_001.ogg', { volume: 0.5, position: new THREE.Vector3(t.x, 1, t.z) });
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'jenga-jackpot', text: 'Tower collapsed - pot lost' });
  }

  private refreshBlocks(force: boolean) {
    if (!this.blocks || !this.tosses) return;
    if (force) {
      for (let ti = 0; ti < this.towers.length; ti++) {
        const t = this.towers[ti]!;
        for (let layer = 0; layer < LAYERS; layer++) {
          this.blocks.setColorAt(ti * LAYERS + layer, _col.set(layer % 2 ? 0x9c6b3f : 0xb98a58));
        }
        this.tosses.setColorAt(ti, _col.set(0xffd23f));
      }
    }
  }

  private composeBlock(ti: number, layer: number, t: Tower, swayX: number, swayZ: number) {
    if (!this.blocks) return;
    const i = ti * LAYERS + layer;
    if ((layer >= t.left && t.fallT < 0) || t.done) { _m.makeScale(0, 0, 0); this.blocks.setMatrixAt(i, _m); return; }
    const even = layer % 2 === 0;
    const sx = even ? 1.6 : 0.5, sz = even ? 0.5 : 1.6;
    const h = (layer + 1) * BLOCK_H;
    const k = (layer + 1) / LAYERS * 0.7;
    const fall = t.fallT >= 0 ? t.fallT : 0;
    const drop = fall * fall * 1.6;
    const spread = fall * 1.1;
    const lx = (swayX + t.leanX) * Math.PI / 180 * k;
    const lz = (swayZ + t.leanZ) * Math.PI / 180 * k;
    _e.set(lz, even ? 0 : Math.PI / 2, -lx, 'YXZ');
    _q.setFromEuler(_e);
    _p.set(t.x + Math.sin(lx) * h * 0.45 + spread, Math.max(0.18, h - BLOCK_H / 2 - drop), t.z + Math.sin(lz) * h * 0.45);
    _m.compose(_p, _q, _s.set(sx, BLOCK_H, sz));
    this.blocks.setMatrixAt(i, _m);
  }

  private render(dt: number) {
    for (let ti = 0; ti < this.towers.length; ti++) {
      const t = this.towers[ti]!;
      if (t.fallT >= 0) {
        t.fallT += dt;
        if (t.fallT > 1.1) { t.fallT = -1; t.left = LAYERS; t.leanX = 0; t.leanZ = 0; }
      }
      if (t.tossT > 0) {
        t.tossT -= dt;
        t.tossY = Math.max(0.2, t.tossY + dt * 2.2 - dt * dt * 9);
        t.tossX += dt * 1.2;
      }
      const idleSway = this.phase === 'idle' ? Math.sin(this.game.time * 0.8 + ti * 1.7) * 2 : 0;
      for (let layer = 0; layer < LAYERS; layer++) this.composeBlock(ti, layer, t, idleSway, idleSway * 0.6);
      if (this.tosses) {
        if (t.tossT > 0) {
          _e.set(t.tossT * 4, t.tossYaw, t.tossT * 3, 'YXZ');
          _q.setFromEuler(_e);
          _m.compose(_p.set(t.tossX, t.tossY, t.tossZ), _q, _s.set(1.6, BLOCK_H, 0.5));
          this.tosses.setMatrixAt(ti, _m);
        } else { _m.makeScale(0, 0, 0); this.tosses.setMatrixAt(ti, _m); }
      }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; if (this.lastHud) this.setHud(''); return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    this.render(dt);

    if (this.phase === 'idle') {
      const nearStart = (p.x + 153) ** 2 + (p.z - CZ) ** 2 < 100;
      this.setHud(nearStart && this.openHours() ? `JENGA JACKPOT - 4 towers, 12 blocks each - finish pays ${PAY.gig} dollars` : '');
      for (let i = 0; i < this.rings.length; i++) this.rings[i]!.setVisible(true);
      if (onFoot && nearStart) {
        (this.game as any).interact?.offer({
          id: 'jenga-start', x: -153, y: 1, z: CZ, r: 6, priority: 3,
          label: this.openHours() ? `Jenga Jackpot - 4 towers, ${PAY.job} dollars a tower, ${PAY.gig} for all 4` : 'Jenga Jackpot - towers stand 12:00 to 20:00',
          act: () => this.begin(false),
        });
      }
      return;
    }

    this.runT -= dt;
    if (this.runT <= 0) {
      this.game.hud.toast('OUT OF TIME', 'The towers hold - try again');
      this.game.bus.emit('mission', { kind: 'fail', id: 'jenga-jackpot' });
      this.stop();
      return;
    }
    const t = this.current();
    if (!t) { this.stop(); return; }
    // Lean settles when you wait - greed pays, patience saves the pot.
    const settle = Math.min(1, dt * 0.55);
    t.leanX -= Math.sign(t.leanX) * Math.min(Math.abs(t.leanX), dt * 2.4 + Math.abs(t.leanX) * settle * 0.4);
    t.leanZ -= Math.sign(t.leanZ) * Math.min(Math.abs(t.leanZ), dt * 2.4 + Math.abs(t.leanZ) * settle * 0.4);
    if (t.fallT < 0 && t.left > 0) {
      this.blip.x = t.x; this.blip.z = t.z; this.blip.size = 10; this.blip.color = '#ffd23f';
      this.game.frameBlips.push(this.blip);
      const deg = Math.round(Math.hypot(t.leanX, t.leanZ));
      const secs = Math.ceil(this.runT);
      this.setHud(`JENGA ${this.idx + 1}/4 - ${t.left} blocks - pot ${t.pot} - wobble ${deg} degrees${deg > 13 ? ' - WAIT, it settles' : ''} - ${secs}s`);
      if (onFoot && (p.x - t.x) ** 2 + (p.z - t.z) ** 2 < 20) {
        const layer = t.left - 1;
        (this.game as any).interact?.offer({
          id: 'jenga-pull', x: t.x, y: 1, z: t.z, r: 4, priority: 5,
          label: `Pull block - layer ${layer + 1} pays ${6 + layer * 3} dollars to the pot`,
          act: () => this.pull(),
        });
      }
    } else this.setHud(`JENGA ${this.idx + 1}/4 - rebuilding... - ${Math.ceil(this.runT)}s`);

    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (t.fallT < 0 && t.left > 0 && Math.hypot(t.leanX, t.leanZ) >= 20) this.collapse(t);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    const t = this.current();
    return { active: this.phase === 'run', visible: this.group.visible, phase: this.phase, tower: this.idx, left: t?.left ?? 0, pot: t?.pot ?? 0, wobble: t ? Math.round(Math.hypot(t.leanX, t.leanZ)) : 0, timeLeft: Math.ceil(Math.max(0, this.runT)) };
  }

  dispose() {
    this.disposed = true; this.phase = 'idle';
    this.blocks?.dispose(); this.tosses?.dispose();
    for (const r of this.rings) r.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).jengaJackpot;
  }
}
