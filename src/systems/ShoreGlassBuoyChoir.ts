import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

// Sunset Shore, water edge at 262,640. Dry-sand front ring at 262,628 (ground y 0).
// The buoys are an instrument: a buoy only sings while the tide lifts it,
// so the player plays the tide, not the tune. One tap offer at the dry ring
// strikes the next rising buoy; striking while every buoy is falling costs 10 s.
// 6 clean notes pay PAY.job.
const CX = 262, CZ = 640;
const FRONT_X = 262, FRONT_Z = 628;
const NEAR = 300;
const CONCERT_LEN = 120;
const NEED_NOTES = 6;
const BUOY_N = 6;
const TIDE_FREQ = 0.5; // rad/s: a full rise+fall is about 12.6 s

interface Buoy { x: number; z: number; phase: number; y: number; rising: boolean; rung: boolean; flash: number; shown: boolean; shownRising: boolean }

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _col = new THREE.Color();

export class ShoreGlassBuoyChoir implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // concert dressing + buoy rings only
  private restRing: InstHandle | null = null;
  private buoyBatch: InstBatch | null = null;
  private buoys: Buoy[] = [];
  private rings: InstHandle[] = [];
  private buoyMat: THREE.MeshStandardMaterial;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: FRONT_X, z: FRONT_Z, color: '#2fd8ff', size: 8 };
  private live = false;
  private timeLeft = 0;
  private clean = 0;
  private swayT = 0;
  private disposed = false;
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).shoreGlassBuoyChoir = this;
    this.group.name = 'shore-glass-buoy-choir';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    // At rest: only the turquoise BUOY sign and one 3 m ring on the dry sand at (262, 628).
    props.add(this.group, 'neon', { x: FRONT_X, y: 4.2, z: FRONT_Z, text: 'BUOY', color: 0x2fd8ff });
    this.restRing = inst.add('ring', { x: FRONT_X, y: 0.06, z: FRONT_Z, scale: 1.5, color: 0x2fd8ff, owner: this.group });
    this.buoyMat = mats.unique({ color: 0x9ff2e8, roughness: 0.15, metalness: 0.1, emissive: 0x1a8f88, emissiveIntensity: 0.7, transparent: true, opacity: 0.92 });
    // Six glass buoys in an arc south of the dry front, in the water.
    for (let i = 0; i < BUOY_N; i++) {
      const a = Math.PI * 0.22 + (i / (BUOY_N - 1)) * Math.PI * 0.56;
      this.buoys.push({ x: CX + Math.cos(a) * 13, z: CZ + 8 + Math.sin(a) * 4, phase: i * 1.1, y: 0, rising: false, rung: false, flash: 0, shown: false, shownRising: false });
    }
    this.buildBuoys();
    this.buildRunDressing();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.live) this.stop(false); });
  }

  private buildBuoys() {
    if (!inst.hasKind('buoy-glass')) {
      const geo = new THREE.SphereGeometry(1, 14, 10);
      this.myGeos.push(geo);
      inst.defineKind('buoy-glass', geo, this.buoyMat);
    }
    const base = new THREE.Matrix4().makeScale(0.62, 0.78, 0.62);
    this.buoyBatch = inst.batch('buoy-glass', BUOY_N, { owner: this.runGroup, base });
    for (let i = 0; i < BUOY_N; i++) {
      _col.setHex(i % 3 === 0 ? 0xff9a5a : i % 3 === 1 ? 0x2fd8ff : 0xffd98a);
      this.buoyBatch.setColorAt(i, _col);
    }
    for (const b of this.buoys) {
      this.rings.push(inst.add('ring', { x: b.x, y: 0.15, z: b.z, scale: 1.3, color: 0x2fd8ff, owner: this.runGroup, visible: false }));
    }
  }

  private buildRunDressing() {
    props.add(this.runGroup, 'lamp', { x: FRONT_X + 8, z: FRONT_Z - 4 });
    props.add(this.runGroup, 'floodlight', { x: FRONT_X - 10, z: FRONT_Z - 4 });
    props.add(this.runGroup, 'stall', { x: FRONT_X - 9, z: FRONT_Z - 8, text: 'TIDE NOTES', color: 0xff7a5c });
    props.add(this.runGroup, 'desk', { x: FRONT_X + 9, z: FRONT_Z - 8, text: 'TIDE' });
    props.add(this.runGroup, 'cones', { x: FRONT_X, z: FRONT_Z - 7 });
  }

  private tideFreq(): number {
    const w: any = (this.game as any).weather;
    const rain = w ? (w.raining === true || (typeof w.cur?.rain === 'number' && w.cur.rain > 0.2)) : false;
    return TIDE_FREQ * (rain ? 1.25 : 1);
  }

  private start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'buoy choir')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.live = true; this.timeLeft = CONCERT_LEN; this.clean = 0;
    this.runGroup.visible = true;
    for (const b of this.buoys) { b.rung = false; b.flash = 0; b.shown = false; b.shownRising = false; }
    this.game.bus.emit('mission', { kind: 'start', id: 'buoy-choir', text: 'Strike the glass buoys while the tide lifts them' });
    this.game.hud.toast('CONCERT OPEN', `Strike ${NEED_NOTES} rising buoys - falling strikes cost 10 s`);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.5, position: _p.set(FRONT_X, 1, FRONT_Z) });
  }

  private strike() {
    if (!this.live) return;
    for (let i = 0; i < this.buoys.length; i++) {
      const b = this.buoys[i];
      if (!b.rung && b.rising) {
        b.rung = true; b.flash = 1; this.clean++;
        this.game.hud.toast(`NOTE ${this.clean}/${NEED_NOTES}`, 'A rising buoy sings');
        (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.6, position: _p.set(b.x, 0.6, b.z) });
        if (this.clean >= NEED_NOTES) this.finish();
        return;
      }
    }
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('FALLING BUOY', '-10 seconds, wait for the tide to lift one');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _p.set(FRONT_X, 1, FRONT_Z) });
    if (this.timeLeft <= 0) { this.game.bus.emit('mission', { kind: 'fail', id: 'buoy-choir' }); this.stop(false); }
  }

  private finish() {
    if (!this.live) return;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'buoy choir concert' });
    this.game.hud.toast('CONCERT BANKED', `+${PAY.job} dollars`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'buoy-choir' });
    this.stop(true);
  }

  private stop(quiet: boolean) {
    if (!this.live) return;
    this.live = false;
    this.runGroup.visible = false;
    for (const h of this.rings) h.setVisible(false);
    if (!quiet) this.game.bus.emit('mission', { kind: 'abandon', id: 'buoy-choir' });
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.live; }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.swayT += d;
    const t = this.swayT;
    const freq = this.tideFreq();
    for (let i = 0; i < this.buoys.length; i++) {
      const b = this.buoys[i];
      const ph = freq * t + b.phase;
      b.y = Math.sin(ph) * 0.35;
      b.rising = Math.cos(ph) > 0.05;
      b.flash = Math.max(0, b.flash - d * 1.4);
      if (this.live && this.buoyBatch) {
        _e.set(Math.sin(t * 0.7 + b.phase) * 0.12, b.phase, Math.cos(t * 0.6 + b.phase) * 0.12);
        _q.setFromEuler(_e);
        _s.setScalar(1 + b.flash * 0.25);
        _m.compose(_p.set(b.x, b.y, b.z), _q, _s);
        this.buoyBatch.setMatrixAt(i, _m);
        const show = !b.rung;
        const ring = this.rings[i];
        if (ring && b.shown !== show) { b.shown = show; ring.setVisible(show); }
        if (ring && show && b.shownRising !== b.rising) { b.shownRising = b.rising; ring.setColor(b.rising ? 0x2fd8ff : 0x8a5a3a); }
      }
    }
    if (this.live && this.buoyBatch) this.buoyBatch.instanceMatrix.needsUpdate = true;
    const p = this.game.player.position;
    const atRing = !this.game.player.vehicle && !this.game.dead && (p.x - FRONT_X) ** 2 + (p.z - FRONT_Z) ** 2 < 36;
    if (this.live) {
      this.timeLeft -= d;
      const anyRising = this.buoys.some((b) => !b.rung && b.rising);
      if (atRing) {
        (this.game as any).interact?.offer({
          id: 'buoy-choir-strike', x: FRONT_X, y: 1, z: FRONT_Z, r: 6, priority: 5,
          label: anyRising ? `Strike rising buoy - ${this.clean}/${NEED_NOTES}` : 'Strike buoy - falling, -10 s',
          act: () => this.strike(),
        });
      }
      this.setHud(`TIDE NOTES ${this.clean}/${NEED_NOTES} - ${Math.max(0, Math.ceil(this.timeLeft))}s${anyRising ? ' - rising!' : ''}`);
      this.game.frameBlips.push(this.blip);
      if (this.timeLeft <= 0) { this.game.bus.emit('mission', { kind: 'fail', id: 'buoy-choir' }); this.stop(false); }
    } else {
      this.setHud('');
      if (atRing) {
        (this.game as any).interact?.offer({
          id: 'buoy-choir-start', x: FRONT_X, y: 1, z: FRONT_Z, r: 6, priority: 3,
          label: `Start the buoy concert - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      }
      this.game.frameBlips.push(this.blip);
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, clean: this.clean, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), buoys: this.buoys.length, rising: this.buoys.filter((b) => b.rising).length };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    for (const h of this.rings) h.remove();
    this.rings.length = 0;
    this.restRing?.remove(); this.restRing = null;
    this.buoyBatch?.dispose(); this.buoyBatch = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.buoyMat.dispose();
    this.hud?.remove();
    delete (this.game as any).shoreGlassBuoyChoir;
  }
}
