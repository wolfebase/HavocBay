import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo, pay } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHint } from '../ui/KeyHint';

const CX = 1404, CZ = 190, GY = 16.4, NEAR = 300;
const WALL_Z = 188, PANEL_Z = 187.68, FRONT_Z = 185.4;
const PANEL_X0 = CX - 12.5, PANEL_DX = 5, PANEL_W = 4.4, PANEL_H = 2.6, PANEL_Y = GY + 1.6;
const RUN_LEN = 300, SPRAY_T = 2, HOLD_T = 25, RIVAL_CYCLE = 20;
const COL_MINE = 0x18c8e8, COL_R0 = 0xff2e88, COL_R1 = 0xff8c1a, COL_BASE = 0x5a554e;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _c2 = new THREE.Color();

interface Panel { owner: 'none' | 'mine' | 'rival'; rival: number; hold: number; spray: number; }
interface Rival {
  model: CharacterModel; x: number; z: number; yaw: number; color: number;
  target: number; phase: 'walk' | 'spray' | 'idle'; phaseT: number; sprayT: number;
}

export class CornerPaint implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private panels: Panel[] = [];
  private panelMesh: THREE.InstancedMesh | null = null;
  private panelGeo: THREE.BufferGeometry | null = null;
  private rivals: Rival[] = [];
  private selRing: InstHandle | null = null;
  private sprayOrb: InstHandle | null = null;
  private cans: InstHandle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#18c8e8', size: 8 };
  private running = false;
  private runT = 0;
  private sel = 0;
  private sprayT = 0;
  private sprayLock = 0;
  private rivalCycle = 8;
  private jobPaid = false;
  private scorePaid = false;
  private cleanStreak = true;
  private heldMax = 0;
  private totalSprayed = 0;
  private totalOver = 0;
  private disposed = false;
  private frame = 0;

  constructor(private game: Game) {
    (game as any).cornerPaint = this;
    this.group.name = 'corner-paint';
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < 6; i++) this.panels.push({ owner: 'none', rival: -1, hold: 0, spray: 0 });
    this.build();
    this.buildRivals();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#7ce8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    const main: THREE.BufferGeometry[] = [], trim: THREE.BufferGeometry[] = [];
    const add = (arr: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); arr.push(g);
    };
    add(main, CX, GY + 1.8, WALL_Z, 32, 3.6, 0.6);
    add(main, CX, GY + 0.15, WALL_Z + 0.8, 32, 0.3, 2.2);
    add(main, CX - 16.4, GY + 1.8, WALL_Z, 0.8, 3.6, 1.1);
    add(main, CX + 16.4, GY + 1.8, WALL_Z, 0.8, 3.6, 1.1);
    add(trim, CX, GY + 3.75, WALL_Z, 32.6, 0.3, 0.9);
    add(trim, CX, GY + 3.35, WALL_Z - 0.34, 32.2, 0.12, 0.08);
    add(trim, CX - 16, GY + 2.9, WALL_Z - 0.34, 1.2, 0.5, 0.08);
    add(trim, CX + 16, GY + 2.9, WALL_Z - 0.34, 1.2, 0.5, 0.08);
    for (const arr of [main, trim]) {
      const geo = mergeGeometries(arr, false);
      arr.forEach((g) => g.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mats.std({ color: arr === main ? 0x7a4a38 : 0x2e3a42, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const geo = new THREE.PlaneGeometry(PANEL_W, PANEL_H);
    this.panelGeo = geo;
    const mesh = new THREE.InstancedMesh(geo, mats.std({ color: 0xffffff, roughness: 0.6, metalness: 0.05 }), 6);
    mesh.castShadow = false; mesh.receiveShadow = false;
    mesh.name = 'corner-paint-panels';
    for (let i = 0; i < 6; i++) {
      _m.makeRotationY(Math.PI);
      _m.setPosition(PANEL_X0 + i * PANEL_DX, PANEL_Y, PANEL_Z);
      mesh.setMatrixAt(i, _m);
      mesh.setColorAt(i, _c.setHex(COL_BASE));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.panelMesh = mesh;
    this.group.add(mesh);
    props.add(this.group, 'stall', { x: CX - 15, y: GY, z: FRONT_Z - 1.5, rotY: 0.25, text: 'SPRAY SHOP', color: 0x18c8e8 });
    props.add(this.group, 'neon', { x: CX, y: GY + 4.6, z: WALL_Z - 0.6, rotY: Math.PI, text: 'CORNER PAINT', color: 0x18c8e8 });
    props.add(this.group, 'floodlight', { x: CX + 14.5, y: GY, z: FRONT_Z - 0.5, rotY: -Math.PI / 2, color: 0xfff2c0 });
    props.add(this.group, 'lamp', { x: CX - 13.5, y: GY, z: FRONT_Z - 3, color: 0xffd98a });
    props.add(this.group, 'lamp', { x: CX + 13.5, y: GY, z: FRONT_Z - 3, color: 0xffd98a });
    props.add(this.group, 'crates', { x: CX - 12, y: GY, z: FRONT_Z - 4.5, rotY: 0.4, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: CX + 12, y: GY, z: FRONT_Z - 4.5, rotY: -0.3, color: 0xff2e88 });
    this.selRing = inst.add('ring', { x: PANEL_X0, y: GY + 0.06, z: FRONT_Z, scale: 2.6, color: 0x18c8e8, owner: this.group });
    this.sprayOrb = inst.add('orb', { x: PANEL_X0, y: PANEL_Y, z: PANEL_Z - 0.7, scale: 0.28, color: 0x18c8e8, owner: this.group, visible: false });
    const canCols = [0x18c8e8, 0xff2e88, 0xff8c1a, 0x3cdc5a];
    for (let i = 0; i < 4; i++) {
      const h = inst.add('box', { x: CX - 15.8 + i * 0.45, y: GY + 0.35, z: FRONT_Z - 0.7, sx: 0.22, sy: 0.55, sz: 0.22, color: canCols[i], owner: this.group });
      this.cans.push(h);
    }
  }

  private buildRivals() {
    const defs = [
      { def: MODELS.man, color: COL_R0, x: CX - 6, look: 'gang' as const, female: false },
      { def: MODELS.woman, color: COL_R1, x: CX + 6, look: 'gang' as const, female: true },
    ];
    defs.forEach((d, i) => {
      const m = new CharacterModel(d.def);
      m.applyLook(randomLook(d.look, d.female, () => 0.15 + i * 0.37));
      m.object.position.set(d.x, GY, FRONT_Z);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.rivals.push({ model: m, x: d.x, z: FRONT_Z, yaw: Math.PI, color: d.color, target: i % 6, phase: 'idle', phaseT: 2 + i * 3, sprayT: 0 });
    });
  }

  start(payEntry = false) {
    if (this.running || this.disposed) return;
    if (payEntry && !charge(this.game, PAY.petty, 'corner paint entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.running = true; this.runT = RUN_LEN;
    this.sel = 0; this.sprayT = 0; this.sprayLock = 0;
    this.jobPaid = false; this.scorePaid = false; this.cleanStreak = true;
    this.heldMax = 0; this.totalSprayed = 0; this.totalOver = 0;
    this.rivalCycle = 6;
    this.game.bus.emit('mission', { kind: 'start', id: 'corner-paint', text: 'Defend the corner wall' });
    this.game.hud.toast('CORNER PAINT', `Hold E to spray - ${keyHint('A', true)} and ${keyHint('D', true)} pick a panel`);
    this.setHud('Spray the wall - hold E on a panel');
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.sprayT = 0;
    if (this.sprayOrb) this.sprayOrb.setVisible(false);
    this.game.bus.emit('mission', { kind: this.jobPaid ? 'pass' : 'fail', id: 'corner-paint' });
    this.setHud('');
  }

  busy() { return this.running; }

  private panelX(i: number) { return PANEL_X0 + i * PANEL_DX; }

  private finishPlayerSpray() {
    if (!this.running || this.sprayLock > 0) return;
    const p = this.panels[this.sel];
    p.owner = 'mine'; p.rival = -1; p.hold = HOLD_T; p.spray = 0;
    this.sprayT = 0; this.sprayLock = 0.4; this.totalSprayed++;
    pay(this.game, PAY.petty, 'corner paint banked');
    this.game.hud.toast('BANKED', `+${PAY.petty} dollars - defend it`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: { x: this.panelX(this.sel), y: PANEL_Y, z: PANEL_Z } });
    this.refreshPanels();
    this.checkHoldMilestones();
  }

  private checkHoldMilestones() {
    let held = 0;
    for (const p of this.panels) if (p.owner === 'mine' && p.hold > 0) held++;
    if (held > this.heldMax) this.heldMax = held;
    if (held >= 5 && !this.jobPaid) {
      this.jobPaid = true;
      pay(this.game, PAY.job, 'corner paint five held');
      this.game.hud.toast('CORNER TAKEN', `+${PAY.job} dollars - 5 panels held`);
      if (this.cleanStreak && !this.scorePaid) {
        this.scorePaid = true;
        pay(this.game, PAY.score, 'corner paint clean sweep');
        this.game.hud.toast('CLEAN SWEEP', `+${PAY.score} dollars - no rival paint-over`);
      }
    }
  }

  private rivalPaint(r: Rival) {
    const p = this.panels[r.target];
    const wasMine = p.owner === 'mine' && p.hold > 0;
    p.owner = 'rival'; p.rival = this.rivals.indexOf(r); p.hold = HOLD_T; p.spray = 0;
    if (wasMine && this.running) {
      this.cleanStreak = false; this.totalOver++;
      const lost = takeUpTo(this.game, PAY.petty, 'rival painted over');
      if (lost > 0) this.game.hud.toast('PAINTED OVER', `-${lost} dollars - re-spray it`);
      else this.game.hud.toast('PAINTED OVER', 'Re-spray it first');
      this.game.wanted.addHeat(6);
    }
    this.refreshPanels();
  }

  private pickRivalTarget(r: Rival): number {
    if (this.running) {
      const mine: number[] = [];
      for (let i = 0; i < 6; i++) if (this.panels[i].owner === 'mine' && this.panels[i].hold > 0) mine.push(i);
      if (mine.length) {
        const pick = mine[Math.floor(Math.random() * mine.length)];
        if (pick !== r.target) return pick;
        return mine[(mine.indexOf(pick) + 1) % mine.length];
      }
    }
    let best = -1, bestD = Infinity;
    for (let i = 0; i < 6; i++) {
      if (this.panels[i].owner === 'rival' && this.panels[i].rival === this.rivals.indexOf(r)) continue;
      const d = Math.abs(this.panelX(i) - r.x);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best >= 0 ? best : Math.floor(Math.random() * 6);
  }

  private refreshPanels() {
    if (!this.panelMesh) return;
    for (let i = 0; i < 6; i++) {
      const p = this.panels[i];
      if (p.owner === 'none') _c.setHex(COL_BASE);
      else {
        const src = p.owner === 'mine' ? COL_MINE : (this.rivals[p.rival]?.color ?? COL_R0);
        const fade = Math.max(0, Math.min(1, p.hold / HOLD_T));
        _c2.setHex(COL_BASE); _c.setHex(src).lerp(_c2, 1 - fade);
      }
      this.panelMesh.setColorAt(i, _c);
    }
    if (this.panelMesh.instanceColor) this.panelMesh.instanceColor.needsUpdate = true;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.running) this.setHud(''); return; }
    this.frame++;
    const p = this.game.player.position;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 12 && hour < 23;
    if (!this.running) {
      if (!this.game.player.vehicle && !this.game.dead && open && (p.x - (CX - 15)) ** 2 + (p.z - (FRONT_Z - 1.5)) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'corner-paint-entry', x: CX - 15, y: GY + 1, z: FRONT_Z - 1.5, r: 4, priority: 3,
          label: `Corner Paint - ${PAY.petty} dollars entry`,
          act: () => this.start(true),
        });
      }
    } else {
      this.runT -= d;
      if (this.runT <= 0) {
        this.game.hud.toast('SHIFT OVER', this.jobPaid ? `Held up to ${this.heldMax} panels` : 'The wall fades - try again');
        this.stop();
      }
      if (!this.game.player.vehicle && !this.game.dead && this.sprayLock <= 0) {
        const tx = this.panelX(this.sel);
        if ((p.x - tx) ** 2 < 81 && p.z < WALL_Z - 1 && p.z > FRONT_Z - 10) {
          (this.game as any).interact?.offer({
            id: 'corner-paint-spray', x: tx, y: PANEL_Y, z: PANEL_Z, r: 6, priority: 4, hold: SPRAY_T,
            label: `Spray panel ${this.sel + 1} - hold`,
            act: () => this.finishPlayerSpray(),
          });
        }
      }
      this.sprayLock = Math.max(0, this.sprayLock - d);
      if (this.game.input.pressed('KeyA')) { this.sel = (this.sel + 5) % 6; this.sprayT = 0; }
      if (this.game.input.pressed('KeyD')) { this.sel = (this.sel + 1) % 6; this.sprayT = 0; }
      const tx = this.panelX(this.sel);
      const canSpray = !this.game.player.vehicle && !this.game.dead && (p.x - tx) ** 2 < 81 && p.z < WALL_Z - 1 && p.z > FRONT_Z - 10;
      if (canSpray && this.game.input.down('KeyE') && this.sprayLock <= 0) {
        this.sprayT += d;
        if (this.sprayT >= SPRAY_T) this.finishPlayerSpray();
      } else if (!canSpray) this.sprayT = Math.max(0, this.sprayT - d * 2);
      if (this.selRing) {
        this.selRing.set(tx, GY + 0.06, FRONT_Z, this.running ? 2.6 : 0.1);
        this.selRing.setColor(this.panels[this.sel].owner === 'mine' ? 0x3cdc5a : 0x18c8e8);
        this.selRing.setVisible(true);
      }
      if (this.sprayOrb) {
        this.sprayOrb.setVisible(this.sprayT > 0.05);
        if (this.sprayT > 0.05) this.sprayOrb.set(tx, PANEL_Y, PANEL_Z - 0.7, 0.28 + this.sprayT * 0.12);
      }
      const held = this.panels.filter((q) => q.owner === 'mine' && q.hold > 0).length;
      const mm = Math.floor(this.runT / 60), ss = Math.floor(this.runT % 60);
      this.setHud(`Panels ${held}/6 held  ${mm}:${String(ss).padStart(2, '0')}  ${this.sprayT > 0.05 ? `spraying ${Math.ceil(this.sprayT)}s` : `hold E on panel ${this.sel + 1}`}`);
    }
    for (const pn of this.panels) {
      if (pn.owner !== 'none') {
        pn.hold -= d;
        if (pn.hold <= 0) { pn.owner = 'none'; pn.rival = -1; }
      }
    }
    this.refreshPanels();
    if (this.running) {
      this.rivalCycle -= d;
      if (this.rivalCycle <= 0) {
        this.rivalCycle = RIVAL_CYCLE;
        for (const r of this.rivals) if (r.phase === 'idle') { r.target = this.pickRivalTarget(r); r.phase = 'walk'; }
      }
    }
    for (const r of this.rivals) {
      if (this.running && r.phase === 'idle' && Math.random() < 0.002) { r.target = this.pickRivalTarget(r); r.phase = 'walk'; }
      this.stepRival(r, d);
    }
    if (this.frame % 30 === 0) this.game.frameBlips.push(this.blip);
  }

  private stepRival(r: Rival, d: number) {
    const tx = this.panelX(r.target);
    if (r.phase === 'walk') {
      const dist = tx - r.x;
      if (Math.abs(dist) < 0.4) {
        r.phase = 'spray'; r.sprayT = 0;
        r.yaw = Math.PI;
        r.model.object.rotation.y = Math.PI;
        r.model.play('aim', 0.15);
      } else {
        const sp = 2.4;
        r.x += Math.sign(dist) * Math.min(Math.abs(dist), sp * d);
        r.yaw = dist > 0 ? Math.PI / 2 : -Math.PI / 2;
        r.model.object.position.set(r.x, GY, r.z);
        r.model.object.rotation.y = r.yaw;
        r.model.locomote(sp);
      }
    } else if (r.phase === 'spray') {
      r.sprayT += d;
      r.model.object.position.set(r.x, GY, r.z);
      if (r.sprayT >= SPRAY_T) {
        this.rivalPaint(r);
        r.phase = 'idle'; r.phaseT = 3 + Math.random() * 4;
        r.model.play('idle', 0.15);
      }
    } else {
      r.phaseT -= d;
      if (r.phaseT <= 0 && !this.running) { r.target = this.pickRivalTarget(r); r.phase = 'walk'; }
    }
    r.model.object.position.set(r.x, GY, r.z);
    const cp = this.game.gfx.camera.position;
    if ((cp.x - r.x) ** 2 + (cp.z - r.z) ** 2 < 32400) r.model.update(d);
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      panels: this.panels.map((p) => p.owner), selected: this.sel,
      held: this.panels.filter((p) => p.owner === 'mine').length,
      heldMax: this.heldMax, runT: Math.max(0, this.runT),
      rivals: this.rivals.length, open: this.game.gfx.timeOfDay >= 12 && this.game.gfx.timeOfDay < 23,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry && m.geometry !== this.panelGeo) m.geometry.dispose();
    });
    if (this.panelGeo) this.panelGeo.dispose();
    if (this.panelMesh) this.panelMesh.dispose();
    this.selRing?.remove(); this.sprayOrb?.remove();
    for (const c of this.cans) c.remove();
    this.cans.length = 0;
    this.hud?.remove();
    delete (this.game as any).cornerPaint;
  }
}
