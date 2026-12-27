import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 824, CZ = -1166, NEAR = 300;
const OPEN_H = 8, CLOSE_H = 17, RUN_S = 240, N_TREE = 6;
const TAP_Y = 1.55, COLLECT_HOLD = 2, TARGET = 6;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _p = new THREE.Vector3();

function hash(n: number): number { const v = Math.sin(n * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v); }

interface Tree {
  x: number; z: number; y: number;
  fill: number;          // 0..1 sap in bucket
  dripT: number;          // seconds left in current drip cycle phase
  falling: boolean;       // a drip is falling now (collect window)
  dropY: number;          // falling drop height
  ant: number;            // head ant progress 0 (ground) .. 1 (bucket)
  antSpeed: number;
  spoiledT: number;       // >0: spoiled flash timer
  shownFill: number;
  shownAnt: number;
}

export class MapleSapTap implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private buckets!: InstBatch;
  private drops!: InstBatch;
  private ants!: InstBatch;
  private ring: ReturnType<typeof inst.add> | null = null;
  private selRing: ReturnType<typeof inst.add> | null = null;
  private discs: Array<ReturnType<typeof inst.add>> = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private sel = 0;
  private prevAxis = 0;
  private collected = 0;
  private antLoss = 0;
  private elapsed = 0;
  private shownSel = -1;
  private wins = 0;
  private trees: Tree[] = [];
  private tappers: CharacterModel[] = [];

  constructor(private game: Game) {
    (game as any).mapleSapTap = this;
    this.group.name = 'maple-sap-tap';
    this.game.gfx.scene.add(this.group);
    try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-maple-sap') ?? '{}').wins) || 0; } catch { this.wins = 0; }
    const offs: Array<[number, number]> = [[-14, -8], [-8, 6], [0, -13], [0, 13], [8, -6], [14, 7]];
    for (let i = 0; i < N_TREE; i++) {
      const x = CX + offs[i][0], z = CZ + offs[i][1];
      this.trees.push({
        x, z, y: this.gy(x, z), fill: 0, dripT: 1 + hash(i + 7) * 3, falling: false,
        dropY: 0, ant: hash(i + 21) * 0.35, antSpeed: 0.022 + hash(i + 33) * 0.02,
        spoiledT: 0, shownFill: -1, shownAnt: -1,
      });
    }
    this.build();
    this.buckets = inst.batch('box', N_TREE, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.42, 0.55) });
    this.drops = inst.batch('orb', N_TREE, { owner: this.group, base: new THREE.Matrix4().makeScale(0.07, 0.07, 0.07) });
    this.ants = inst.batch('sphere', N_TREE * 3, { owner: this.group, base: new THREE.Matrix4().makeScale(0.09, 0.09, 0.09) });
    this.refreshAll(true);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'maplesap', name: 'MAPLE SAP', glyph: 'M', bg: '#8a4b1f',
      rows: () => [
        { t: 'Maple Sap Tap', s: this.active ? `${Math.max(0, Math.ceil(this.timeLeft))}s left - ${this.collected}/${TARGET} buckets` : `Open ${OPEN_H}:00-${CLOSE_H}:00`, c: '#ffd23f' },
        { t: 'Start tapping', s: `${PAY.petty} dollars entry`, act: () => this.start() },
      ],
    });
  }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 66.1;
  }

  private build() {
    this.ring = inst.add('ring', { x: CX, y: this.gy(CX, CZ + 10) + 0.08, z: CZ + 10, scale: 4.5, color: 0xffd23f, owner: this.group });
    this.selRing = inst.add('ringThin', { x: CX, y: this.gy(CX, CZ) + 0.06, z: CZ, scale: 1.1, color: 0x7ee8ff, owner: this.group });
    props.add(this.group, 'stall', { x: CX, y: this.gy(CX, CZ + 10), z: CZ + 10, rotY: Math.PI, text: 'MAPLE\nSAP', color: 0xd98a2e });
    props.add(this.group, 'crates', { x: CX + 4.5, y: this.gy(CX + 4.5, CZ + 9), z: CZ + 9, rotY: -0.3, color: 0x8a5a3a });
    props.add(this.group, 'lamp', { x: CX - 5, y: this.gy(CX - 5, CZ - 3), z: CZ - 3, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 6, y: this.gy(CX + 6, CZ - 5), z: CZ - 5, rotY: -0.6, color: 0xffe9a0 });
    props.add(this.group, 'bench', { x: CX - 4, y: this.gy(CX - 4, CZ + 10), z: CZ + 10, rotY: 0.2, color: 0x8a5a3a });

    // Trunks + tap spouts, merged. Canopies, merged. One mesh per material.
    const trunkParts: THREE.BufferGeometry[] = [];
    const leafParts: THREE.BufferGeometry[] = [];
    for (const t of this.trees) {
      const h = 3.2 + hash(t.x + t.z) * 0.8;
      const trunk = new THREE.CylinderGeometry(0.24, 0.38, h, 7).toNonIndexed();
      trunk.translate(t.x, t.y + h / 2, t.z);
      trunkParts.push(trunk);
      const spout = new THREE.BoxGeometry(0.5, 0.1, 0.1).toNonIndexed();
      spout.translate(t.x + 0.28, t.y + TAP_Y, t.z);
      trunkParts.push(spout);
      for (let k = 0; k < 3; k++) {
        const r = 1.35 + hash(t.x * 3 + k * 17) * 0.5;
        const leaf = new THREE.SphereGeometry(r, 10, 8).toNonIndexed();
        leaf.translate(t.x + (k - 1) * 0.7, t.y + h + 0.5 + (k === 1 ? 0.55 : 0), t.z + (k === 2 ? 0.5 : -0.3));
        leafParts.push(leaf);
      }
    }
    const tg = mergeGeometries(trunkParts, false); trunkParts.forEach((g) => g.dispose());
    if (tg) {
      const mesh = new THREE.Mesh(tg, mats.std({ color: 0x6b4a2a, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.userData.noBatch = true;
      this.group.add(mesh);
    }
    const lg = mergeGeometries(leafParts, false); leafParts.forEach((g) => g.dispose());
    if (lg) {
      const mesh = new THREE.Mesh(lg, mats.std({ color: 0x2f7a3a, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.userData.noBatch = true;
      this.group.add(mesh);
    }
    // Sap signs: amber discs on the ground under each tap, from SharedInst.
    for (let i = 0; i < N_TREE; i++) {
      const t = this.trees[i];
      this.discs.push(inst.add('disc', { x: t.x + 0.55, y: t.y + 0.05, z: t.z, scale: 0.7, color: 0xffb23f, owner: this.group }));
    }
    for (let i = 0; i < 4; i++) {
      const a = hash(i + 90) * Math.PI * 2, r = 8 + hash(i + 91) * 5;
      const x = CX + Math.cos(a) * r, z = CZ + Math.sin(a) * r;
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook(i % 2 ? 'casual' : 'worker', i % 2 === 1, () => 0.25 + i * 0.13));
      m.object.position.set(x, this.gy(x, z), z);
      m.object.rotation.y = Math.atan2(CX - x, CZ - z);
      m.whenReady.then(() => { if (!this.disposed) { try { m.play('idle', 0); } catch { /* clip optional */ } } }).catch(() => {});
      this.group.add(m.object);
      this.tappers.push(m);
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'maple sap entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`);
      return;
    }
    this.active = true; this.timeLeft = RUN_S; this.sel = 0; this.collected = 0; this.antLoss = 0;
    for (const t of this.trees) { t.fill = 0; t.ant = 0.1 + hash(this.game.time + t.x) * 0.2; t.spoiledT = 0; t.shownFill = -1; t.shownAnt = -1; }
    this.refreshAll(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'maple-sap-tap', text: 'Collect 6 buckets before the ants spoil them' });
    this.game.hud.toast('MAPLE SAP TAP', '4 minutes - collect while a drip is falling, before the ants arrive');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: _p.set(CX, this.gy(CX, CZ) + 1, CZ) });
  }

  stop() { if (this.active) this.finish(false, 'stopped'); }
  busy() { return this.active; }

  private finish(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (ok) {
      this.wins++;
      try { localStorage.setItem('havocbay-maple-sap', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
      const perfect = this.antLoss === 0;
      const pay = perfect ? PAY.score : PAY.job;
      this.game.bus.emit('cash', { amount: pay, reason: perfect ? 'sap run, no ant loss' : 'sap run complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'maple-sap-tap' });
      this.game.hud.toast(perfect ? 'CLEAN SAP RUN' : 'SAP RUN DONE', `+${pay} dollars - ${this.collected} buckets`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'maple-sap-tap' });
      this.game.hud.toast(why === 'time' ? 'TIME UP' : 'SAP TAP OVER', 'The buckets wait for the next run');
    }
    this.setHud('');
  }

  private resetTree(t: Tree) {
    t.fill = 0; t.ant = 0; t.dripT = 1.5 + hash(t.x + this.game.time) * 2; t.falling = false; t.spoiledT = 0;
  }

  private collect(t: Tree) {
    if (!this.active || !t.falling) return;
    this.collected++;
    t.fill = 0; t.falling = false; t.dripT = 3 + hash(this.game.time + t.x) * 2;
    this.game.bus.emit('cash', { amount: 8, reason: 'sap bucket' });
    this.game.hud.toast(`BUCKET ${this.collected}/${TARGET}`, t.ant > 0.6 ? 'Collected just before the ants - phew' : 'Sweet sap, bucket banked');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_003.ogg', { volume: 0.35, position: _p.set(t.x, t.y + 1, t.z) });
    if (this.collected >= TARGET) this.finish(true, 'done');
  }

  private spoil(t: Tree) {
    const lost = takeUpTo(this.game, PAY.petty, 'sap spoiled by ants');
    this.antLoss++;
    t.spoiledT = 3;
    this.game.hud.toast('ANTS GOT THE BUCKET', lost > 0 ? `-${lost} dollars - the sap is spoiled` : 'The sap is spoiled');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.35, position: _p.set(t.x, t.y + 1, t.z) });
    this.resetTree(t);
    t.spoiledT = 3;
  }

  private refreshAll(force = false) {
    for (let i = 0; i < N_TREE; i++) {
      const t = this.trees[i];
      const key = Math.floor(t.fill * 4);
      if (force || key !== t.shownFill) {
        t.shownFill = key;
        const c = t.spoiledT > 0 ? 0xd83a2a : t.fill <= 0.02 ? 0x9a8a76 : t.fill < 0.6 ? 0xc97a24 : 0xffb23f;
        this.buckets.setColorAt(i, _c.setHex(c));
      }
      if (force) {
        _m.makeScale(1, 1, 1); _m.setPosition(t.x + 0.55, t.y + 0.22, t.z);
        this.buckets.setMatrixAt(i, _m);
        this.drops.setColorAt(i, _c.setHex(0xffc94d));
        t.shownAnt = Math.floor(t.ant * 20);
      }
      // Drop: only visible while falling, racing down every 0.7 s.
      if (t.falling) {
        _m.makeScale(1, 1, 1); _m.setPosition(t.x + 0.28, t.dropY, t.z);
      } else {
        _m.makeScale(0.001, 0.001, 0.001); _m.setPosition(t.x + 0.28, t.y + TAP_Y, t.z);
      }
      this.drops.setMatrixAt(i, _m);
      // Ant line: 3 ants trailing the head up the trunk face.
      const headShown = Math.floor(t.ant * 20);
      if (force || headShown !== t.shownAnt) {
        t.shownAnt = headShown;
        for (let a = 0; a < 3; a++) {
          const prog = Math.max(0, t.ant - a * 0.1);
          _m.makeScale(1, 1, 1);
          _m.setPosition(t.x + 0.3, t.y + 0.1 + prog * 1.35, t.z + 0.12);
          this.ants.setMatrixAt(i * 3 + a, _m);
          this.ants.setColorAt(i * 3 + a, _c.setHex(prog >= 1 ? 0xd83a2a : 0x332211));
        }
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (dt <= 0) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.elapsed += d;

    // Ambient + run simulation: drips, fill, ant lines (always, so the show spot is alive).
    for (const t of this.trees) {
      if (t.spoiledT > 0) t.spoiledT -= d;
      if (!t.falling) {
        t.dripT -= d;
        if (t.dripT <= 0) { t.falling = true; t.dropY = t.y + TAP_Y; }
      } else {
        t.dropY -= d * 1.9;
        if (t.dropY <= t.y + 0.5) { t.dropY = t.y + TAP_Y; t.fill = Math.min(1, t.fill + 0.18); }
        t.dripT -= d;
        if (t.dripT < -4.5) { t.falling = false; t.dripT = 2.5 + hash(t.x + this.elapsed) * 2.5; }
      }
      t.ant = Math.min(1, t.ant + t.antSpeed * d * (this.active ? 1.35 : 1));
      if (t.ant >= 1 && t.spoiledT <= 0) {
        if (this.active) this.spoil(t);
        else { this.resetTree(t); }
      }
    }
    this.refreshAll();

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const sel = this.trees[this.sel];
    const atSel = onFoot && sel && (p.x - sel.x) ** 2 + (p.z - sel.z) ** 2 < 30;
    const atStall = onFoot && (p.x - CX) ** 2 + (p.z - (CZ + 10)) ** 2 < 25;
    const inGrove = onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 625;

    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(false, 'time'); return; }
      if (inGrove) {
        const ax = this.game.input.axis('KeyA', 'KeyD');
        if (ax !== 0 && ax !== this.prevAxis) {
          this.sel = (this.sel + (ax > 0 ? 1 : N_TREE - 1)) % N_TREE;
          const t = this.trees[this.sel];
          if (t) this.game.hud.toast(`TREE ${this.sel + 1}`, t.falling ? 'Drip falling - hold to collect' : `Ants ${Math.round(t.ant * 100)} percent up - wait for a drip`);
        }
        this.prevAxis = ax;
        if (atSel && sel?.falling) {
          (this.game as any).interact?.offer({
            id: 'maple-sap-collect', x: sel.x, y: sel.y + 1, z: sel.z, r: 5, priority: 7, hold: COLLECT_HOLD,
            label: `Hold to collect tree ${this.sel + 1} - drip falling, ants ${Math.round(sel.ant * 100)} percent up`,
            act: () => this.collect(sel),
          });
        } else if (atSel) {
          (this.game as any).interact?.offer({
            id: 'maple-sap-wait', x: sel.x, y: sel.y + 1, z: sel.z, r: 5, priority: 6,
            label: `Tree ${this.sel + 1} - wait for a drip, ants ${Math.round(sel.ant * 100)} percent up`,
            act: () => this.game.hud.toast('WAIT FOR THE DRIP', 'Collect only while sap is falling'),
          });
        }
      }
      this.game.frameBlips.push(this.blip);
    } else if (this.open() && atStall) {
      (this.game as any).interact?.offer({
        id: 'maple-sap-start', x: CX, y: this.gy(CX, CZ + 10) + 1, z: CZ + 10, r: 5, priority: 5, hold: 1,
        label: `Start sap tapping - entry ${PAY.petty} dollars, 4 minutes`,
        act: () => this.start(),
      });
    }

    if (this.sel !== this.shownSel) {
      this.shownSel = this.sel;
      const t = this.trees[this.sel];
      if (t) this.selRing?.set(t.x, t.y + 0.06, t.z, 1.15);
    }
    if (dx * dx + dz * dz < 120 * 120) for (const w of this.tappers) w.update(dt);

    const secs = Math.max(0, Math.ceil(this.timeLeft));
    const mm = Math.floor(secs / 60), ss = String(secs % 60).padStart(2, '0');
    if (this.active && atSel && sel) {
      this.setHud(`TREE ${this.sel + 1} - ${sel.falling ? 'DRIP FALLING' : 'wait for drip'} - ants ${Math.round(sel.ant * 100)}% - ${this.collected}/${TARGET} - ${mm}:${ss}`);
    } else if (this.active) {
      this.setHud(`MAPLE SAP ${this.collected}/${TARGET} - ${mm}:${ss} left - A/D pick a tree`);
    } else if (onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
      this.setHud(this.open() ? `MAPLE SAP - entry ${PAY.petty} dollars, 6 buckets to finish` : 'MAPLE SAP - open 08:00-17:00');
    } else this.setHud('');
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, sel: this.sel + 1,
      collected: this.collected, antLoss: this.antLoss,
      falling: this.trees.filter((t) => t.falling).length,
      ants: this.trees.map((t) => Math.round(t.ant * 100)), timeLeft: Math.max(0, Math.round(this.timeLeft)), wins: this.wins,
    };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry && !(m.geometry as any).userData?.shared) m.geometry.dispose();
    });
    this.ring?.remove();
    this.selRing?.remove();
    for (const d of this.discs) d.remove();
    this.buckets?.dispose();
    this.drops?.dispose();
    this.ants?.dispose();
    this.hud?.remove();
    delete (this.game as any).mapleSapTap;
  }
}
