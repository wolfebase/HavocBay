// clearing: 24
/**
 * S2483 - Avalanche Sled Chain: one slide rolls the next.
 * Shove one sled with your car and it accelerates down the ridge; a
 * rolling sled knocks the next idle sled loose, so one good shove can
 * roll the whole slope. A sled that lands in a ring banks PAY.petty,
 * all 4 rings pay PAY.job, a chain of 4 sleds from one shove pays
 * PAY.score, and a car-shoved sled that stops without a ring costs
 * PAY.petty. 6 inst sleds, 4 inst rings, 1 spawned car, 300 s run.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -1267, CZ = -1030;
const NEAR = 300, RUN_SECONDS = 300;
const DX = 0.7071, DZ = 0.7071; // downhill, south-east
const PX = -DZ, PZ = DX; // perpendicular
const RED = 0xd83a2a, GREEN = 0x3cdc5a, GOLD = 0xffd23f, GREY = 0x8a8f96;

const COL_RED = new THREE.Color(RED);
const COL_GREEN = new THREE.Color(GREEN);
const COL_GOLD = new THREE.Color(GOLD);
const COL_GREY = new THREE.Color(GREY);

interface Sled { hx: number; hz: number; x: number; z: number; speed: number; rolling: boolean; scored: boolean; source: 'car' | 'chain' | ''; chain: number; wobble: number; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, arr = new Float32Array(n * 3), c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  list.push(tint(g.translate(x, y, z).toNonIndexed(), hex));
}
function sledGeometry(): THREE.BufferGeometry | null {
  const parts: THREE.BufferGeometry[] = [];
  part(parts, new THREE.BoxGeometry(1.5, 0.22, 2.7), RED, 0, 0.18, 0); // deck
  part(parts, new THREE.BoxGeometry(1.5, 0.5, 0.18), 0xb02820, 0, 0.45, -1.25); // back rest
  part(parts, new THREE.BoxGeometry(1.5, 0.22, 0.5), 0x8c1f18, 0, 0.35, 1.15); // front curl
  part(parts, new THREE.BoxGeometry(0.14, 0.16, 2.5), 0x6b7280, -0.66, 0.08, 0); // runner L
  part(parts, new THREE.BoxGeometry(0.14, 0.16, 2.5), 0x6b7280, 0.66, 0.08, 0); // runner R
  part(parts, new THREE.BoxGeometry(0.9, 0.16, 0.9), 0xffd23f, 0, 0.38, -0.3); // seat pad
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return geo;
}

export class AvalancheSledChain implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private sleds!: InstBatch;
  private rings!: InstBatch;
  private snow: InstHandle[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private car: Vehicle | null = null;
  private sledState: Sled[] = [];
  private ringPos: { x: number; z: number }[] = [];
  private running = false;
  private timeLeft = 0;
  private chainId = 0;
  private chainCount = 0;
  private chainPaid = false;
  private ringsScored = 0;
  private allRingsPaid = false;
  private runs = 0;
  private bestChain = 0;
  private disposed = false;
  private _dummy = new THREE.Object3D();
  private _col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).avalancheSledChain = this;
    this.group.name = 'avalanche-sled-chain';
    this.game.gfx.scene.add(this.group);
    const ground = (x: number, z: number) => { try { const v = this.game.city.heightAt(x, z); if (Number.isFinite(v)) return v; } catch { /* fallback */ } return 89.4; };
    // sled homes: staggered up the slope, rings down the slope
    for (let i = 0; i < 6; i++) {
      const a = -22 + i * 7.2, off = i % 2 ? 2.2 : -2.2;
      this.sledState.push({ hx: CX + DX * a + PX * off, hz: CZ + DZ * a + PZ * off, x: 0, z: 0, speed: 0, rolling: false, scored: false, source: '', chain: 0, wobble: i * 1.3 });
    }
    for (let i = 0; i < 4; i++) {
      const a = 20 + i * 6.5, off = i % 2 ? -3 : 3;
      this.ringPos.push({ x: CX + DX * a + PX * off, z: CZ + DZ * a + PZ * off });
    }
    const gx = CX - DX * 10, gz = CZ - DZ * 10;
    props.add(this.group, 'gantry', { x: gx, z: gz, rotY: Math.PI / 4, text: 'SLED CHAIN', color: 0xffd23f });
    props.add(this.group, 'cones', { x: CX - DX * 6 + PX * 6, z: CZ - DZ * 6 + PZ * 6, rotY: Math.PI / 4 });
    props.add(this.group, 'cones', { x: CX + DX * 12 - PX * 6, z: CZ + DZ * 12 - PZ * 6, rotY: Math.PI / 4 });
    props.add(this.group, 'lamp', { x: gx + PX * 5, z: gz + PZ * 5 });
    props.add(this.group, 'floodlight', { x: CX + DX * 18 + PX * 7, z: CZ + DZ * 18 + PZ * 7, rotY: -Math.PI / 4 });
    props.add(this.group, 'crates', { x: gx - PX * 5, z: gz - PZ * 5, rotY: 0.4 });
    for (let i = 0; i < 6; i++) {
      const a = -14 + i * 9, off = i % 2 ? 5.5 : -5.5;
      const x = CX + DX * a + PX * off, z = CZ + DZ * a + PZ * off;
      this.snow.push(inst.add('disc', { x, y: ground(x, z) + 0.04, z, scale: 3.2, color: 0xf4f8ff, owner: this.group }));
    }
    if (!inst.hasKind('avalanche-sled')) {
      const geo = sledGeometry();
      if (geo) inst.defineKind('avalanche-sled', geo, mats.std({ vertexColors: true, roughness: 0.6 }));
      else inst.defineKind('avalanche-sled', new THREE.BoxGeometry(1.5, 0.3, 2.7), mats.std({ color: RED, roughness: 0.6 }));
    }
    this.sleds = inst.batch('avalanche-sled', 6, { owner: this.group, color: RED });
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(3.2, 1, 3.2), color: GOLD });
    this.resetSleds();
    this.refreshRings();
    const kind = 'suv' in VEHICLE_SPECS ? 'suv' : 'sedan';
    const cx = CX - DX * 26 + PX * 6, cz = CZ - DZ * 26 + PZ * 6;
    this.car = this.game.spawnVehicle(kind, new THREE.Vector3(cx, ground(cx, cz) + 1, cz), Math.PI / 4, 0xd8322a);
    this.car.input.handbrake = true;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'sled-chain', name: 'SLED CHAIN', glyph: 'S', bg: '#a62c1c',
        rows: () => [
          { t: 'Avalanche Sled Chain', s: this.running ? `${Math.ceil(this.timeLeft)}s left - chain x${this.chainCount}, rings ${this.ringsScored}/4` : this.openHours() ? '10:00-17:00, one shove can roll the whole slope' : 'Closed - opens 10:00', c: '#ffd23f' },
          { t: 'Start a run', s: this.running ? 'Run live' : `${PAY.petty} dollars entry, chain of 4 pays ${PAY.score} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stop(); });
  }

  private ground(x: number, z: number): number { try { const v = this.game.city.heightAt(x, z); if (Number.isFinite(v)) return v; } catch { /* fallback */ } return 89.4; }
  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 17; }
  busy(): boolean { return this.running; }

  private resetSleds() {
    for (const s of this.sledState) { s.x = s.hx; s.z = s.hz; s.speed = 0; s.rolling = false; s.scored = false; s.source = ''; s.chain = 0; }
    this.refreshSleds();
  }
  private refreshSleds() {
    for (let i = 0; i < this.sledState.length; i++) {
      const s = this.sledState[i], d = this._dummy;
      d.position.set(s.x, this.ground(s.x, s.z) + 0.1, s.z);
      d.rotation.set(s.rolling ? 0.06 * Math.sin(this.game.time * 7 + s.wobble) : 0, Math.atan2(DX, DZ), s.rolling ? 0.05 * Math.cos(this.game.time * 6 + s.wobble) : 0);
      d.scale.set(1, 1, 1); d.updateMatrix();
      this.sleds.setMatrixAt(i, d.matrix);
      this.sleds.setColorAt(i, s.scored ? COL_GREEN : s.rolling ? COL_GOLD : COL_RED);
    }
  }
  private refreshRings() {
    for (let i = 0; i < this.ringPos.length; i++) {
      const d = this._dummy;
      d.position.set(this.ringPos[i].x, this.ground(this.ringPos[i].x, this.ringPos[i].z) + 0.06, this.ringPos[i].z);
      d.rotation.set(0, 0, 0); d.scale.set(1, 1, 1); d.updateMatrix();
      this.rings.setMatrixAt(i, d.matrix);
    }
    this._col.set(GOLD);
    for (let i = 0; i < 4; i++) this.rings.setColorAt(i, this._col);
  }

  start() {
    if (this.disposed || this.running || this.game.dead) return;
    if (!this.openHours()) { this.game.hud.toast('SLED CHAIN CLOSED', 'Open 10:00-17:00'); return; }
    if (!charge(this.game, PAY.petty, 'sled chain entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.running = true; this.timeLeft = RUN_SECONDS; this.ringsScored = 0; this.allRingsPaid = false;
    this.chainCount = 0; this.chainPaid = false; this.chainId = 0;
    this.resetSleds();
    this.game.bus.emit('mission', { kind: 'start', id: 'avalanche-sled-chain', text: 'Shove a sled - a chain of 4 pays ' + PAY.score + ' dollars' });
    this.game.hud.toast('SHOVE A SLED!', 'Drive into one - it rolls the next. Rings pay ' + PAY.petty + ' dollars');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }
  stop() {
    if (!this.running) return;
    this.running = false; this.timeLeft = 0; this.chainCount = 0;
    this.resetSleds(); this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'avalanche-sled-chain', text: 'Run ended' });
  }

  private launch(s: Sled, speed: number, source: 'car' | 'chain', chain: number) {
    s.rolling = true; s.speed = speed; s.source = source; s.chain = chain;
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_heavy_000.ogg', { volume: 0.4, position: { x: s.x, y: 1, z: s.z } as any }); } catch { /* optional */ }
  }
  private shoveFromCar() {
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) return;
    const sp = Math.abs(v.speed);
    if (sp < 2) return;
    for (const s of this.sledState) {
      if (s.rolling || s.scored) continue;
      const dx = s.x - v.position.x, dz = s.z - v.position.z;
      if (dx * dx + dz * dz < 2.6 * 2.6) {
        this.chainId++; this.chainCount = 1; this.chainPaid = false;
        this.launch(s, Math.min(11, 3.5 + sp * 0.6), 'car', this.chainId);
        this.game.hud.toast('SHOVED!', 'Watch it roll - it should knock the next one loose');
        break;
      }
    }
  }
  private stepSleds(d: number) {
    let dirty = false;
    for (const s of this.sledState) {
      if (!s.rolling) continue;
      const along = (s.x - CX) * DX + (s.z - CZ) * DZ;
      s.speed = Math.min(13, s.speed + (along > 42 ? -6 : 3.4) * d);
      s.x += DX * s.speed * d; s.z += DZ * s.speed * d;
      dirty = true;
      // knock the next idle sled loose
      for (const o of this.sledState) {
        if (o === s || o.rolling || o.scored) continue;
        const dx = o.x - s.x, dz = o.z - s.z;
        if (dx * dx + dz * dz < 3.4 * 3.4) {
          this.launch(o, Math.max(6, s.speed * 0.9), 'chain', s.chain);
          if (s.chain === this.chainId) { this.chainCount++; this.bestChain = Math.max(this.bestChain, this.chainCount); }
          this.game.hud.toast('CHAIN x' + this.chainCount, 'One slide rolls the next');
          if (this.chainCount >= 4 && !this.chainPaid) {
            this.chainPaid = true;
            this.game.bus.emit('cash', { amount: PAY.score, reason: 'sled chain of 4' });
            this.game.hud.toast('CHAIN OF 4!', '+' + PAY.score + ' dollars');
            try { this.game.wanted?.addHeat?.(15); } catch { /* optional */ }
          }
        }
      }
      // landing ring?
      if (!s.scored) {
        for (let i = 0; i < this.ringPos.length; i++) {
          const dx = this.ringPos[i].x - s.x, dz = this.ringPos[i].z - s.z;
          if (dx * dx + dz * dz < 3.2 * 3.2) {
            s.rolling = false; s.speed = 0; s.scored = true;
            this.ringsScored++;
            this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sled in ring' });
            this.game.hud.toast('RING!', '+' + PAY.petty + ' dollars - ' + this.ringsScored + '/4 rings');
            try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
            if (this.ringsScored >= 4 && !this.allRingsPaid) { this.allRingsPaid = true; this.game.bus.emit('cash', { amount: PAY.job, reason: 'all 4 rings' }); this.game.hud.toast('ALL 4 RINGS!', '+' + PAY.job + ' dollars'); }
            break;
          }
        }
      }
      // run out of slope
      if (s.rolling && ((s.x - s.hx) * (s.x - s.hx) + (s.z - s.hz) * (s.z - s.hz) > 60 * 60 || s.speed <= 0.2)) {
        s.rolling = false; s.speed = 0;
        if (!s.scored && s.source === 'car') { takeUpTo(this.game, PAY.petty, 'sled stopped'); this.game.hud.toast('SLED STOPPED', '-' + PAY.petty + ' dollars - shove it harder'); }
        else if (!s.scored) this.game.hud.toast('SLED STOPPED', 'It did not reach a ring');
      }
    }
    if (dirty) this.refreshSleds();
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const near = (p.x - CX) * (p.x - CX) + (p.z - CZ) * (p.z - CZ) < 576;
    this.blip.color = this.openHours() ? '#ffd23f' : '#888888'; this.blip.size = this.running ? 11 : 9;
    this.game.frameBlips.push(this.blip);
    if (!this.running) {
      if (near && !this.game.dead) (this.game as any).interact?.offer({
        id: 'sled-chain-start', x: CX - DX * 10, y: 1, z: CZ - DZ * 10, r: 10, priority: 4, vehicleOk: true,
        label: this.openHours() ? 'Start sled chain - ' + PAY.petty + ' dollars entry, 5 minutes, chain of 4 pays ' + PAY.score + ' dollars' : 'Sled chain closed - open 10:00-17:00',
        act: () => this.start(),
      });
      this.setHud(near ? 'SLED CHAIN - shove a sled, it rolls the next - 10:00-17:00' : '');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.runs++; this.stop(); this.game.hud.toast('RUN OVER', 'Chain best ' + this.bestChain + ' - shove again'); return; }
    if (this.game.dead) { this.stop(); return; }
    this.shoveFromCar();
    this.stepSleds(d);
    if (near && !this.game.dead) (this.game as any).interact?.offer({
      id: 'sled-chain-stop', x: CX - DX * 10, y: 1, z: CZ - DZ * 10, r: 10, priority: 2, vehicleOk: true,
      label: 'End sled chain run', act: () => this.stop(),
    });
    this.setHud(`SLED CHAIN - ${Math.ceil(this.timeLeft)}s - chain x${this.chainCount} - rings ${this.ringsScored}/4`);
  }

  debug() {
    let rolling = 0, scored = 0;
    for (const s of this.sledState) { if (s.rolling) rolling++; if (s.scored) scored++; }
    return { active: this.running, visible: this.group.visible, running: this.running, rolling, scored, rings: this.ringsScored, chain: this.chainCount, bestChain: this.bestChain, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), open: this.openHours(), x: CX, z: CZ };
  }

  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }

  dispose() {
    this.disposed = true; this.running = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    try { this.sleds.dispose(); this.rings.dispose(); } catch { /* already gone */ }
    for (const h of this.snow) { try { h.remove(); } catch { /* already gone */ } }
    this.snow.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).avalancheSledChain;
  }
}
