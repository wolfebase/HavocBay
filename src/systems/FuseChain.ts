import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import { inst, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';

const CX = -82, CZ = -287;
const NEAR = 300;
const RUN_TIME = 240;
const OPEN_H = 13, CLOSE_H = 21;
const CHAIN_LEN = 6;
const MAX_BARRELS = 24;
const REACH = 9;
const POP_RADIUS = 9;
const CATCH_COST = 10;
const CATCH_HEAT = 10;

// Four chain sites on the sidewalks either side of the x = -82 road (11 m off the
// centre, clear of the driving lanes). Each chain snakes 6 barrels along the walk.
const SITES: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  [[-71, -272], [-71, -268], [-71, -264], [-71, -260], [-71, -256], [-71, -252]],
  [[-93, -302], [-93, -298], [-93, -294], [-93, -290], [-93, -286], [-93, -282]],
  [[-71, -322], [-71, -318], [-71, -314], [-71, -310], [-71, -306], [-71, -302]],
  [[-93, -272], [-93, -268], [-93, -264], [-93, -260], [-93, -256], [-93, -252]],
];
const HUB: readonly [number, number] = [-71, -287];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _col = new THREE.Color();

interface Barrel { x: number; z: number; fuse: number; site: number }

export class FuseChain implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: HUB[0], z: HUB[1], color: '#ff9f1f', size: 9 };
  private barrels: InstBatch;
  private fuses: InstBatch;
  private ring = inst.add('ring', { x: HUB[0], y: 0.06, z: HUB[1], scale: 3, color: 0xff9f1f, owner: this.group });
  private orb = inst.add('orb', { x: HUB[0], y: 1, z: HUB[1], scale: 0.5, color: 0xff7733, owner: this.group });
  private active = false;
  private lit = false;
  private siteIdx = 0;
  private left = RUN_TIME;
  private tickAcc = 0;
  private chain = 0;
  private done = 0;
  private caught = 0;
  private state: Barrel[] = [];

  constructor(private game: Game) {
    (game as any).fuseChain = this;
    this.group.name = 'fuse-chain';
    this.game.gfx.scene.add(this.group);
    this.group.add(this.runGroup);
    this.ring.setVisible(false);
    this.orb.setVisible(false);
    // Idle front: one small sign and one lamp only; the rest is run-only.
    props.add(this.group, 'sign', { x: HUB[0] - 3, z: HUB[1] + 3, rotY: Math.PI, text: 'FUSE', color: 0xcc7a2e });
    props.add(this.group, 'lamp', { x: HUB[0] + 3, z: HUB[1] - 5 });
    this.runGroup.visible = false;
    props.add(this.runGroup, 'neon', { x: HUB[0], y: 4.2, z: HUB[1] - 1, rotY: -Math.PI / 2, text: 'FUSE', color: 0xcc7a2e });
    props.add(this.runGroup, 'stall', { x: HUB[0] + 3, z: HUB[1] + 4, rotY: -Math.PI / 2, text: 'FUSE CREW', color: 0xcc7a2e });
    props.add(this.runGroup, 'barrels', { x: HUB[0] + 2, z: HUB[1] + 5, rotY: 0.3, color: 0x9c3a3a });
    props.add(this.runGroup, 'crates', { x: HUB[0] + 3, z: HUB[1] - 4, rotY: 0.4 });
    for (let i = 0; i < SITES.length; i++) {
      const s = SITES[i][0];
      // Crates on the pavement strip (14 m off x=-82); near the z=-328 road
      // they shift 8 m north so they stay 14 m off that road too.
      props.add(this.runGroup, 'crates', { x: s[0] + (s[0] < CX ? -3 : 3), z: s[1] + (s[1] < -300 ? 8 : 1), rotY: 0.35 + i * 0.2 });
    }
    this.barrels = inst.batch(prop('barrelUnit'), MAX_BARRELS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 1, 0.35) });
    this.fuses = inst.batch('box', (CHAIN_LEN - 1) * SITES.length, { owner: this.group });
    this.barrels.visible = false;
    this.fuses.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'fuse', name: 'FUSE', glyph: 'F', bg: '#c0392b',
      rows: () => this.active
        ? [{ t: 'Fuse run', s: `${this.done}/4 chains - ${Math.ceil(this.left)}s left`, c: '#ffd23f' }, { t: 'Abort run', s: 'Give up the gig', act: () => this.stop(false) }]
        : [{ t: 'Fuse chains', s: this.open() ? `Open ${OPEN_H}:00-${CLOSE_H}:00 - ${PAY.gig} dollars` : `Opens ${OPEN_H}:00`, c: '#ffd23f' }, { t: 'Start a run', s: `4 chains - ${PAY.gig} dollars`, act: () => this.start() }],
    });
  }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private addHeat(h: number) {
    try { (this.game as any).wanted?.addHeat?.(h); } catch { /* heat is a bonus, not a gate */ }
  }

  private buildChains() {
    this.state = [];
    let idx = 0;
    for (let s = 0; s < SITES.length; s++) {
      for (const p of SITES[s]) this.state.push({ x: p[0], z: p[1], fuse: -1, site: s });
      for (let k = 0; k < CHAIN_LEN - 1; k++) {
        const a = SITES[s][k], b = SITES[s][k + 1];
        _q.setFromAxisAngle(_up, 0);
        _m.compose(_p.set((a[0] + b[0]) / 2, 0.12, (a[1] + b[1]) / 2), _q, _s.set(0.18, 0.12, Math.hypot(b[0] - a[0], b[1] - a[1]) + 0.7));
        this.fuses.setMatrixAt(idx * (CHAIN_LEN - 1) + k, _m);
        this.fuses.setColorAt(idx * (CHAIN_LEN - 1) + k, _col.setHex(0xd8b25a));
      }
      idx++;
    }
    for (let i = 0; i < MAX_BARRELS; i++) {
      const b = this.state[i];
      if (!b) continue;
      _q.setFromAxisAngle(_up, i * 0.4);
      _m.compose(_p.set(b.x, 0, b.z), _q, _s.set(1, 1, 1));
      this.barrels.setMatrixAt(i, _m);
      this.barrels.setColorAt(i, _col.setHex(0xd8262c));
      this.barrels.handles[i].setVisible(true);
    }
    this.barrels.visible = true;
    this.fuses.visible = true;
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.lit = false; this.siteIdx = 0; this.done = 0;
    this.left = RUN_TIME; this.tickAcc = 0; this.chain = 0; this.caught = 0;
    this.runGroup.visible = true;
    this.buildChains();
    this.game.bus.emit('mission', { kind: 'start', id: 'fuse-chain', text: 'Light 4 fuse chains: string them, light once, get clear' });
    this.game.hud.toast('FUSE RUN', '4 chains - light one, then get clear before it reaches you');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.lit = false;
    this.runGroup.visible = false;
    this.barrels.visible = false;
    this.fuses.visible = false;
    this.ring.setVisible(false);
    this.orb.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'fuse-chain' });
    if (ok) this.game.hud.toast('GIG BANKED', `All 4 chains cleared: +${PAY.gig} dollars`);
    else this.game.hud.toast('RUN OVER', 'The fuse crew packs up');
  }

  private lightSite() {
    const first = this.state[this.siteIdx * CHAIN_LEN];
    if (!first || first.fuse !== -1) return;
    first.fuse = 2;
    this.lit = true; this.chain = 0;
    this.game.hud.toast('LIT!', 'Get clear - the fuse is running');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.6, position: new THREE.Vector3(first.x, 1, first.z) });
  }

  private pop(b: Barrel, idx: number) {
    b.fuse = -2; this.chain++;
    this.barrels.handles[idx].setVisible(false);
    const p = this.game.player.position;
    if ((p.x - b.x) ** 2 + (p.z - b.z) ** 2 < POP_RADIUS * POP_RADIUS) {
      this.caught++;
      this.left = Math.max(0, this.left - CATCH_COST);
      this.addHeat(CATCH_HEAT);
      this.game.hud.toast('CAUGHT IN YOUR OWN CHAIN!', `-${CATCH_COST}s and +${CATCH_HEAT} heat`);
    }
    this.game.bus.emit('explosion', { position: new THREE.Vector3(b.x, 0.6, b.z), radius: 6 });
    (this.game as any).pedestrians?.scare?.(new THREE.Vector3(b.x, 0, b.z), 25);
    for (let i = 0; i < this.state.length; i++) {
      const o = this.state[i];
      if (o.fuse === -1 && (o.x - b.x) ** 2 + (o.z - b.z) ** 2 < REACH * REACH) o.fuse = 1;
    }
  }

  private chainTick() {
    let anyBurning = false;
    for (let i = 0; i < this.state.length; i++) {
      const b = this.state[i];
      if (b.fuse <= 0) continue;
      anyBurning = true;
      b.fuse -= 1;
      if (b.fuse > 0) {
        this.barrels.setColorAt(i, _col.setHex(0xff8830));
        this.orb.set(b.x, 1.1, b.z, 0.55);
        this.orb.setVisible(true);
      } else if (b.fuse === 0) {
        this.barrels.setColorAt(i, _col.setHex(0xffdd33));
        this.orb.set(b.x, 1.1, b.z, 0.55);
        this.orb.setVisible(true);
        b.fuse = 0.001;
      }
    }
    if (!anyBurning) this.orb.setVisible(false);
    // Pop anything that finished this tick (fuse 0.001 was primed last tick).
    for (let i = 0; i < this.state.length; i++) {
      const b = this.state[i];
      if (b.fuse === 0.001) { b.fuse = -2; this.pop(b, i); }
    }
    if (!this.active || !this.lit) return;
    const site = this.state.slice(this.siteIdx * CHAIN_LEN, this.siteIdx * CHAIN_LEN + CHAIN_LEN);
    if (site.length && site.every((b) => b.fuse === -2)) {
      this.orb.setVisible(false);
      if (this.chain >= CHAIN_LEN) {
        this.done++;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'fuse chain cleared' });
        this.game.hud.toast(`CHAIN ${this.done}/4 CLEARED`, `+${PAY.job} dollars`);
      } else {
        this.game.hud.toast('CHAIN FIZZLED', 'Too few barrels burned');
      }
      this.siteIdx++; this.lit = false;
      if (this.siteIdx >= SITES.length) {
        if (this.done >= SITES.length) {
          this.game.bus.emit('cash', { amount: PAY.gig, reason: 'all fuse chains' });
          this.stop(true);
        } else this.stop(false);
      }
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (this.active) {
      this.left -= d;
      if (this.left <= 0) { this.stop(false); return; }
      this.tickAcc += d;
      if (this.tickAcc >= 1) { this.tickAcc = 0; this.chainTick(); if (!this.active) return; }
      const first = this.state[this.siteIdx * CHAIN_LEN];
      if (first) {
        this.blip.x = first.x; this.blip.z = first.z;
        this.blip.color = this.lit ? '#ff5533' : '#ffd23f';
        this.game.frameBlips.push(this.blip);
        this.ring.set(first.x, 0.06, first.z, 3 + 0.3 * Math.sin(this.game.time * 3.5));
        this.ring.setVisible(true);
        if (onFoot && !this.lit && (p.x - first.x) ** 2 + (p.z - first.z) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'fuse-chain-light', x: first.x, y: 1, z: first.z, r: 6, priority: 3,
            label: `Light the fuse - chain ${this.done + 1}/4`, act: () => this.lightSite(),
          });
        }
        if (onFoot && this.lit) {
          (this.game as any).interact?.offer({
            id: 'fuse-chain-clear', x: first.x, y: 1, z: first.z, r: 6, priority: 3,
            label: 'Get clear - chain burning', act: () => {},
          });
        }
      }
      this.setHud(`FUSE ${this.done}/4 chains - ${this.lit ? `CHAIN x${this.chain} - GET CLEAR!` : 'LIGHT THE FUSE'} - ${Math.ceil(this.left)}s`);
      if (onFoot && (p.x - HUB[0]) ** 2 + (p.z - HUB[1]) ** 2 < 36) {
        (this.game as any).interact?.offer({ id: 'fuse-chain-abort', x: HUB[0], y: 1, z: HUB[1], r: 6, priority: 4, label: 'Abort the run', act: () => this.stop(false) });
      }
    } else {
      this.ring.setVisible(false);
      this.orb.setVisible(false);
      if (onFoot && this.open() && (p.x - HUB[0]) ** 2 + (p.z - HUB[1]) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'fuse-chain-start', x: HUB[0], y: 1, z: HUB[1], r: 6, priority: 3,
          label: `Start fuse chains - 4 chains, ${PAY.gig} dollars`,
          act: () => this.start(),
        });
        this.setHud(`FUSE CHAINS ${OPEN_H}:00-${CLOSE_H}:00 - string 4 chains, light once, get clear`);
      } else {
        this.setHud('');
      }
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, done: this.done, site: this.siteIdx, lit: this.lit, chain: this.chain, caught: this.caught, left: Math.ceil(this.left), hour: this.game.gfx.timeOfDay };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.barrels.dispose();
    this.fuses.dispose();
    this.ring.remove();
    this.orb.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).fuseChain;
  }
}
