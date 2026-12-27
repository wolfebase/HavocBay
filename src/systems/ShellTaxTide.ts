import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 1036, CZ = 338, GY = 3.1, NEAR = 300;
const STALL_X = 1023, STALL_Z = 351;
const RUN_S = 240, GOAL = 4;
const POOLS: { x: number; z: number }[] = [
  { x: 1022, z: 344 }, { x: 1034, z: 344 }, { x: 1046, z: 344 },
  { x: 1028, z: 357 }, { x: 1044, z: 357 },
];
const PERIOD = 18; // seconds per pool fill/drain cycle
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Pool { level: number; filling: boolean; cool: number; shown: number; shownFill: boolean; }

export class ShellTaxTide implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private pools: Pool[] = [];
  private poolBatch!: InstBatch;
  private ringBatch!: InstBatch;
  private barFill: HTMLDivElement | null = null;
  private barLabel: HTMLDivElement | null = null;
  private barWrap: HTMLDivElement | null = null;
  private ownGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastBar = -1;
  private lastBarFill = -1;
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#ffd23f', size: 9 };
  private running = false;
  private timeLeft = 0;
  private collected = 0;
  private drainedHits = 0;
  private collectCd = 0;
  private elapsed = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).shellTaxTide = this;
    this.group.name = 'shell-tax-tide';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < POOLS.length; i++) this.pools.push({ level: 0.5, filling: true, cool: 0, shown: -1, shownFill: false });
    this.build();
    this.makeHud();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    // PropKit dressing: stall (hero), lamp, floodlight, neon, plus helpers.
    props.add(this.group, 'stall', { x: STALL_X, y: GY, z: STALL_Z, rotY: Math.PI, text: 'SHELL TAX', color: 0x18b8c8 });
    props.add(this.group, 'lamp', { x: STALL_X - 4, y: GY, z: STALL_Z + 1 });
    props.add(this.group, 'floodlight', { x: STALL_X + 4.5, y: GY, z: STALL_Z - 1, rotY: -0.4 });
    props.add(this.group, 'neon', { x: CX, y: GY + 4.2, z: 342.4, rotY: Math.PI, text: 'TIDE TAX', color: 0x18b8c8 });
    props.add(this.group, 'crates', { x: STALL_X - 3.4, y: GY, z: STALL_Z - 2.2, rotY: 0.3, color: 0xc8a23a });
    props.add(this.group, 'barrels', { x: STALL_X + 3.6, y: GY, z: STALL_Z + 2.4, rotY: -0.2, color: 0x18b8c8 });
    props.add(this.group, 'bench', { x: 1052, y: GY, z: 351, rotY: -0.5 });
    // Merged sand basins + boardwalk planks, one mesh per material.
    const sand: THREE.BufferGeometry[] = [];
    for (const p of POOLS) {
      const g = new THREE.CylinderGeometry(3.5, 3.7, 0.3, 20);
      g.translate(p.x, GY + 0.15, p.z);
      sand.push(g);
    }
    const sg = mergeGeometries(sand, false);
    sand.forEach((g) => g.dispose());
    if (sg) { this.ownGeos.push(sg);
      const mesh = new THREE.Mesh(sg, mats.std({ color: 0xd9c08a, roughness: 1 }));
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const planks: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 7; i++) {
      const g = new THREE.BoxGeometry(1.3, 0.18, 4.4).toNonIndexed();
      g.translate(1029 + i * 1.5, GY + 0.09, 362.5);
      planks.push(g);
    }
    const pg = mergeGeometries(planks, false);
    planks.forEach((g) => g.dispose());
    if (pg) { this.ownGeos.push(pg);
      const mesh = new THREE.Mesh(pg, mats.look('wood'));
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // 5 tide pools (one inst batch) and 4 tax rings (one inst batch).
    this.poolBatch = inst.batch('disc', POOLS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(3, 1, 3) });
    this.ringBatch = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(3.4, 1, 3.4) });
    for (let i = 0; i < POOLS.length; i++) {
      _m.makeTranslation(POOLS[i].x, GY + 0.32, POOLS[i].z);
      this.poolBatch.setMatrixAt(i, _m);
      this.poolBatch.setColorAt(i, _c.setHex(0x18b8c8));
    }
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(POOLS[i].x, GY + 0.34, POOLS[i].z);
      this.ringBatch.setMatrixAt(i, _m);
      this.ringBatch.setColorAt(i, _c.setHex(0xffd23f));
    }
  }

  private makeHud() {
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const wrap = document.createElement('div');
    this.barWrap = wrap;
    wrap.style.cssText = 'width:240px;pointer-events:none;text-align:center';
    this.barLabel = document.createElement('div');
    this.barLabel.style.cssText = 'font:700 13px Rajdhani,sans-serif;color:#aef2ff;text-shadow:0 2px 4px #000';
    this.barLabel.textContent = 'TIDE';
    const track = document.createElement('div');
    track.style.cssText = 'height:10px;background:rgba(0,0,0,.55);border:1px solid #aef2ff;border-radius:5px;overflow:hidden';
    this.barFill = document.createElement('div');
    this.barFill.style.cssText = 'height:100%;width:50%;background:#18b8c8';
    track.appendChild(this.barFill);
    wrap.appendChild(this.barLabel); wrap.appendChild(track);
    this.game.hud.region('tr').appendChild(wrap);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 16; }

  private start() {
    if (this.running || this.disposed) return;
    if (!this.isOpen()) { this.game.hud.toast('SHELL TAX CLOSED', 'Open 08:00 to 16:00'); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'shell tax tide entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return;
    }
    this.running = true; this.timeLeft = RUN_S; this.collected = 0; this.drainedHits = 0; this.collectCd = 0;
    for (const p of this.pools) p.cool = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'shell-tax-tide', text: 'Collect filling pools' });
    this.game.hud.toast('SHELL TAX TIDE', `Collect ${GOAL} filling pools - ${Math.round(RUN_S / 60)} minutes`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private finish(success: boolean) {
    if (!this.running) return;
    this.running = false;
    if (success && this.collected >= GOAL) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'shell tax tide - 4 pools' });
      this.game.hud.toast('TIDE TAX PAID', `+${PAY.job} dollars`);
      if (this.drainedHits === 0) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'shell tax tide - no drained pools' });
        this.game.hud.toast('CLEAN TIDE', `+${PAY.score} dollars bonus`);
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'shell-tax-tide' });
    } else if (this.collected > 0) {
      this.game.hud.toast('TIDE OUT', `${this.collected} pool${this.collected === 1 ? '' : 's'} banked`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'shell-tax-tide' });
    } else {
      this.game.bus.emit('mission', { kind: 'abandon', id: 'shell-tax-tide' });
    }
    this.setHud('');
  }

  stop() { this.finish(false); }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy() { return this.running; }

  private collect(i: number) {
    if (!this.running || this.collectCd > 0) return;
    const pool = this.pools[i];
    if (pool.cool > 0) return;
    this.collectCd = 0.6;
    pool.cool = 6;
    if (pool.filling && pool.level > 0.25) {
      this.collected++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'shell tax tide - filling pool' });
      this.game.hud.toast('SHELLS BANKED', `+${PAY.petty} dollars - ${this.collected}/${GOAL}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
      if (this.collected >= GOAL) this.finish(true);
    } else {
      this.drainedHits++;
      const lost = takeUpTo(this.game, PAY.petty, 'shell tax tide - drained pool');
      this.game.wanted.addHeat(5);
      this.game.hud.toast('DRAINED POOL', lost > 0 ? `-${lost} dollars` : 'The tide took it');
    }
  }

  private nearestPool(): number {
    const p = this.game.player.position; let best = -1, bd = 12.25;
    for (let i = 0; i < POOLS.length; i++) {
      const dx = p.x - POOLS[i].x, dz = p.z - POOLS[i].z, d2 = dx * dx + dz * dz;
      if (d2 < bd) { bd = d2; best = i; }
    }
    return best;
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.elapsed += d;
    if (this.collectCd > 0) this.collectCd -= d;
    // Tide state per pool: level rises then falls on its own phase.
    for (let i = 0; i < this.pools.length; i++) {
      const pool = this.pools[i];
      if (pool.cool > 0) pool.cool -= d;
      const ph = this.elapsed / PERIOD + i * 0.37;
      pool.level = 0.5 + 0.5 * Math.sin(ph * Math.PI * 2);
      pool.filling = Math.cos(ph * Math.PI * 2) > 0;
      const bucket = Math.round(pool.level * 10);
      const showFill = pool.filling && pool.cool <= 0;
      if (bucket !== pool.shown || showFill !== pool.shownFill) {
        pool.shown = bucket; pool.shownFill = showFill;
        _m.makeTranslation(POOLS[i].x, GY + 0.32, POOLS[i].z);
        this.poolBatch.setMatrixAt(i, _m);
        this.poolBatch.setColorAt(i, _c.setHex(pool.cool > 0 ? 0x555555 : showFill ? 0x18d8ff : pool.level < 0.3 ? 0x7a6a45 : 0x3a6a7a));
        if (i < 4) this.ringBatch.setColorAt(i, _c.setHex(showFill ? 0xffd23f : pool.level < 0.3 ? 0xff5544 : 0x8a8f96));
      }
    }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const nearIdx = onFoot ? this.nearestPool() : -1;
    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(this.collected >= GOAL); }
      else {
        // W/S and A/D walk the player (core on-foot movement); the HUD reads the tide.
        void this.game.input.axis('KeyA', 'KeyD'); void this.game.input.axis('KeyS', 'KeyW');
        const n = nearIdx >= 0 ? this.pools[nearIdx] : null;
        const tidePct = n ? Math.round(n.level * 100) : Math.round((0.5 + 0.5 * Math.sin(this.elapsed / PERIOD * Math.PI * 2)) * 100);
        const label = n ? (n.filling && n.level > 0.25 ? `TIDE ${tidePct}% FILLING` : n.level < 0.3 ? `TIDE ${tidePct}% DRAINED` : `TIDE ${tidePct}% FALLING`) : 'TIDE - find a pool';
        if (label !== this.barLabel?.textContent) { this.lastBar = -1; if (this.barLabel) this.barLabel.textContent = label; }
        const fillPct = Math.round(tidePct / 2);
        if (fillPct !== this.lastBarFill && this.barFill) {
          this.lastBarFill = fillPct;
          this.barFill.style.width = `${fillPct}%`;
          this.barFill.style.background = n && n.filling && n.level > 0.25 ? '#18d8ff' : n && n.level < 0.3 ? '#ff5544' : '#c8a23a';
        }
        const mins = Math.ceil(this.timeLeft / 60);
        this.setHud(`${this.collected}/${GOAL} pools - ${mins} min left - hold the prompt at a filling pool`);
        if (nearIdx >= 0) {
          const pool = this.pools[nearIdx];
          const good = pool.filling && pool.level > 0.25;
          (this.game as any).interact?.offer({
            id: `shell-tax-pool-${nearIdx}`, x: POOLS[nearIdx].x, y: GY + 1, z: POOLS[nearIdx].z, r: 3.5, priority: 5, hold: 1,
            label: good ? `Collect filling pool - +${PAY.petty} dollars` : `Collect drained pool - costs ${PAY.petty} dollars`,
            act: () => this.collect(nearIdx),
          });
        }
      }
    } else {
      if (this.barFill) { this.barFill.style.width = '50%'; this.lastBarFill = -1; }
      if (this.barLabel && this.barLabel.textContent !== 'TIDE') this.barLabel.textContent = 'TIDE';
      this.setHud('');
      if (onFoot && this.isOpen() && (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'shell-tax-start', x: STALL_X, y: GY + 1, z: STALL_Z, r: 4, priority: 3,
          label: `Shell Tax Tide - entry ${PAY.petty} dollars`,
          act: () => this.start(),
        });
        this.game.frameBlips.push(this.blip);
      } else if (this.isOpen()) {
        this.game.frameBlips.push(this.blip);
      }
    }
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, open: this.isOpen(),
      pools: POOLS.length, collected: this.collected, drainedHits: this.drainedHits,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.running = false;
    this.poolBatch?.dispose();
    this.ringBatch?.dispose();
    this.hud?.remove(); this.hud = null;
    this.barWrap?.remove(); this.barWrap = null;
    this.barFill = null; this.barLabel = null;
    this.game.gfx.scene.remove(this.group); // PropKit geometry/materials are shared and cached: removal only
    for (const g of this.ownGeos) g.dispose();
    this.ownGeos.length = 0;
    delete (this.game as any).shellTaxTide;
  }
}
