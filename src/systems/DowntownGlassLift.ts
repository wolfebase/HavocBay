/**
 * S4367 - Downtown Glass Lift: the cable is the lift.
 * The glass cab only rises while the cable stays taut, so you feed cable on
 * the rise and ease off on the slack. One offer starts a 150 s shift for
 * PAY.petty; tap to feed only while the cable is taut, a slack feed costs
 * 10 s. Six clean rises bank PAY.job. One glass shaft, one cable rail on a
 * merged mesh and one cab at (12, -94), pavement north of street z = -82.
 * At rest only the warm-white LIFT sign and one 3 m ring.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 12, CZ = -94;
const NEED = 6, RIDE_S = 150, SLACK_COST = 10;
const TAUT_CYCLE = 10, TAUT_ON = 6;
const CAB_Y0 = 1.0, CAB_STEP = 1.35, TOP_Y = 13.2;
const FAR = 300;

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo.toNonIndexed();
}
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, color: number) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  parts.push(coloured(g, color));
}
function plain(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  parts.push(g);
}

export class DowntownGlassLift implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private cab = new THREE.Group();
  private cable: THREE.Mesh | null = null;
  private glassMat = mats.unique({ color: 0xfff6dd, emissive: 0xffe9b0, emissiveIntensity: 0.3, roughness: 0.15, metalness: 0.1 });
  private ring: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffe9b0', size: 9, job: true };
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private active = false;
  private rises = 0;
  private rideT = 0;
  private taut = true;
  private tween = 0;
  private fromY = CAB_Y0; private toY = CAB_Y0; private cy = CAB_Y0;
  private lastCabY = NaN; private lastEmissive = NaN; private lastRingColor = -1;

  constructor(private game: Game) {
    (game as any).downtownGlassLift = this;
    this.group.name = 'downtown-glass-lift';
    this.runGroup.name = 'downtown-glass-lift-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0xffe9b0, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9b0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'glasslift', name: 'GLASS LIFT', glyph: 'G', bg: '#4d3d0b',
      rows: () => [
        { t: 'Downtown glass lift', s: this.active ? `${this.rises}/${NEED} rises - ${this.taut ? 'cable TAUT' : 'cable slack'} - ${Math.ceil(this.rideT)}s` : 'Open - feed the cable', c: '#ffe9b0' },
        { t: this.active ? 'Feed the cable' : 'Start a taut rise', s: this.active ? (this.taut ? 'Tap to feed' : 'Slack: tap costs 10 s') : `${PAY.petty} dollars`, act: () => { if (this.active) this.feed(); else this.start(); } },
      ],
    });
  }

  private build() {
    const steel = mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.5 });
    // Shaft frame + cable rail: one merged, vertex-coloured mesh.
    const sp: THREE.BufferGeometry[] = [];
    for (const dx of [-1.4, 1.4]) for (const dz of [-1.5, 1.5])
      box(sp, 0.35, 13, 0.35, CX + dx, 6.5, CZ + dz, 0x3a454e);
    box(sp, 3.4, 0.5, 3.6, CX, TOP_Y, CZ, 0x222a31); // top beam
    box(sp, 3.8, 0.3, 3.8, CX, 0.15, CZ, 0x565f66); // base plinth
    for (const dx of [-1.4, 1.4]) for (const y of [4, 8, 12])
      box(sp, 0.25, 0.25, 3.0, CX + dx, y, CZ, 0xffd23f); // amber rail strips
    for (const dx of [-1.1, 1.1]) { // the cable rail: two vertical cables + pulleys
      box(sp, 0.09, 12.6, 0.09, CX + dx, 6.6, CZ, 0x1a1f24);
      box(sp, 0.35, 0.5, 0.35, CX + dx, TOP_Y - 0.4, CZ, 0x565f66);
    }
    const shaftGeo = mergeGeometries(sp, false);
    sp.forEach((g) => g.dispose());
    if (shaftGeo) {
      this.myGeos.push(shaftGeo);
      const mesh = new THREE.Mesh(shaftGeo, steel);
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    // Shaft glass + lamp head: one merged mesh on the one unique emissive material.
    const gp: THREE.BufferGeometry[] = [];
    plain(gp, 2.9, 11.5, 0.08, CX, 6.1, CZ - 1.5); // back glass
    plain(gp, 0.08, 11.5, 3.0, CX - 1.4, 6.1, CZ); // side glass
    plain(gp, 0.08, 11.5, 3.0, CX + 1.4, 6.1, CZ);
    plain(gp, 1.2, 0.35, 0.2, CX, 12.7, CZ + 1.55); // shaft lamp, front top
    plain(gp, 0.3, 0.3, 0.3, CX - 1.1, TOP_Y - 1.0, CZ); // cable sheaves
    plain(gp, 0.3, 0.3, 0.3, CX + 1.1, TOP_Y - 1.0, CZ);
    const glassGeo = mergeGeometries(gp, false);
    gp.forEach((g) => g.dispose());
    if (glassGeo) {
      this.myGeos.push(glassGeo);
      const mesh = new THREE.Mesh(glassGeo, this.glassMat);
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    // Cab frame: one merged mesh.
    const fp: THREE.BufferGeometry[] = [];
    box(fp, 2.4, 0.2, 2.8, 0, 0.1, 0, 0x565f66);
    box(fp, 2.4, 0.22, 2.8, 0, 2.15, 0, 0x222a31);
    for (const dx of [-1.15, 1.15]) for (const dz of [-1.35, 1.35])
      box(fp, 0.14, 2.0, 0.14, dx, 1.1, dz, 0x8b97a3);
    box(fp, 2.4, 0.35, 0.14, 0, 1.95, 1.35, 0xffd23f); // amber front header
    box(fp, 2.4, 0.35, 0.14, 0, 1.95, -1.35, 0xffd23f);
    box(fp, 0.14, 0.25, 2.8, -1.15, 0.32, 0, 0xffd23f);
    box(fp, 0.14, 0.25, 2.8, 1.15, 0.32, 0, 0xffd23f);
    const frameGeo = mergeGeometries(fp, false);
    fp.forEach((g) => g.dispose());
    if (frameGeo) {
      this.myGeos.push(frameGeo);
      this.cab.add(new THREE.Mesh(frameGeo, steel));
    }
    // Cab glass on the same unique emissive material.
    const cp: THREE.BufferGeometry[] = [];
    plain(cp, 2.2, 1.55, 0.08, 0, 1.12, 1.35);
    plain(cp, 2.2, 1.55, 0.08, 0, 1.12, -1.35);
    plain(cp, 0.08, 1.55, 2.6, -1.15, 1.12, 0);
    plain(cp, 0.08, 1.55, 2.6, 1.15, 1.12, 0);
    const cabGlassGeo = mergeGeometries(cp, false);
    cp.forEach((g) => g.dispose());
    if (cabGlassGeo) {
      this.myGeos.push(cabGlassGeo);
      this.cab.add(new THREE.Mesh(cabGlassGeo, this.glassMat));
    }
    // Live cable from the cab roof to the top beam (part of the one moving cab).
    const cableGeo = new THREE.BoxGeometry(0.12, 1, 0.12);
    this.myGeos.push(cableGeo);
    this.cable = new THREE.Mesh(cableGeo, steel);
    this.cab.add(this.cable);
    this.cab.position.set(CX, this.cy, CZ);
    this.runGroup.add(this.cab);
    // Warm-white LIFT sign at rest, facing the street; the rest of the kit
    // lives in runGroup and appears only while a run is live.
    props.add(this.group, 'neon', { x: CX, y: 4.5, z: CZ + 2.2, text: 'LIFT', color: 0xfff2cc });
    props.add(this.runGroup, 'lamp', { x: 9.2, z: CZ - 1 });
    props.add(this.runGroup, 'floodlight', { x: 15.2, z: CZ - 1, rotY: -Math.PI / 2 });
    props.add(this.runGroup, 'sign', { x: 9.2, z: CZ - 5, rotY: Math.PI / 2, text: 'GLASS LIFT', color: 0xffd23f });
    props.add(this.runGroup, 'stall', { x: 15.4, z: CZ - 6, rotY: -Math.PI / 2, text: 'CABLE FEED', color: 0xffd23f });
    props.add(this.runGroup, 'crates', { x: 8.6, z: CZ - 7, rotY: 0.4 });
  }

  private hideRun() {
    this.active = false;
    this.tween = 0;
    this.cy = CAB_Y0;
    this.runGroup.visible = false;
    if (this.lastRingColor !== -1) { this.ring?.setColor(0xffe9b0); this.lastRingColor = -1; }
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'glass lift taut rise')) this.game.hud.toast('GLASS LIFT', 'Taut rise started on credit');
    this.active = true; this.rideT = RIDE_S; this.rises = 0;
    this.tween = 0; this.cy = CAB_Y0; this.fromY = this.toY = CAB_Y0;
    this.runGroup.visible = true;
    this.taut = this.isTaut();
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-glass-lift', text: 'Feed the cable only while it is taut - six clean rises bank the lift' });
    this.game.hud.toast('GLASS LIFT', this.taut ? 'Cable taut - tap to feed' : 'Cable slack - wait for taut');
  }

  stop() {
    if (!this.active) return;
    this.hideRun();
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'downtown-glass-lift' });
  }

  private feed() {
    if (!this.active || this.tween > 0 || this.rises >= NEED) return;
    if (!this.taut) {
      this.rideT -= SLACK_COST;
      this.game.hud.toast('SLACK CABLE', `Fed on slack - ${SLACK_COST} s gone`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: _audioPos.set(CX, 4, CZ) });
      if (this.rideT <= 0) { this.hideRun(); this.setHud(''); this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-glass-lift' }); }
      return;
    }
    this.rises++;
    this.fromY = this.cy;
    this.toY = CAB_Y0 + this.rises * CAB_STEP;
    this.tween = 1.2;
    this.game.hud.toast('CABLE TAUT', `${this.rises} of ${NEED} clean rises`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: _audioPos.set(CX, 4, CZ) });
    if (this.rises >= NEED) this.finish();
  }

  private finish() {
    this.hideRun();
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'six clean taut rises' });
    const peds = (this.game as any).pedestrians?.peds?.length ?? 0;
    this.game.hud.toast('LIFT BANKED', `+${PAY.job} dollars - ${peds} peds watching`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-glass-lift' });
    this.setHud('');
  }

  private isTaut() {
    return (this.game.time % TAUT_CYCLE) < TAUT_ON;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const d2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    if (d2 > FAR * FAR) { this.group.visible = false; return; }
    if (!this.group.visible) this.group.visible = true;
    const p = this.game.player.position;
    if (!this.active) {
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) (this.game as any).interact?.offer({
        id: 'downtown-glass-lift-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 5,
        label: `Feed the cable - ${PAY.petty} dollars`,
        act: () => this.start(),
      });
      return;
    }
    const d = Math.min(dt, 0.05);
    this.taut = this.isTaut();
    // Shaft lamp + cab glass pulse on the one unique emissive material, and
    // the ground ring flips colour with the cable, both only on change.
    const emissive = this.taut ? 1.4 + Math.sin(this.game.time * 6) * 0.5 : 0.15;
    if (Math.abs(emissive - this.lastEmissive) > 0.01) { this.glassMat.emissiveIntensity = emissive; this.lastEmissive = emissive; }
    const ringColor = this.taut ? 0x4dff88 : 0xff5544;
    if (ringColor !== this.lastRingColor) { this.ring?.setColor(ringColor); this.lastRingColor = ringColor; }
    if (this.tween > 0) {
      this.tween -= d;
      const k = 1 - Math.max(0, this.tween) / 1.2;
      this.cy = this.fromY + (this.toY - this.fromY) * k;
      if (this.tween <= 0) this.cy = this.toY;
    }
    if (this.cy !== this.lastCabY) {
      this.lastCabY = this.cy;
      this.cab.position.y = this.cy;
      if (this.cable) {
        const len = Math.max(0.2, TOP_Y - this.cy - 2.2);
        this.cable.scale.y = len;
        this.cable.position.y = 2.2 + len / 2;
      }
    }
    this.rideT -= d;
    if (this.rideT <= 0) {
      this.hideRun(); this.setHud('');
      this.game.hud.toast('SHIFT OVER', `${this.rises} of ${NEED} clean rises`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-glass-lift' });
      return;
    }
    this.game.frameBlips.push(this.blip);
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
      (this.game as any).interact?.offer({
        id: 'downtown-glass-lift-feed', x: CX, y: 1, z: CZ, r: 6, priority: 6,
        label: this.taut ? `Feed the cable - TAUT (${this.rises}/${NEED})` : `Slack cable - feed costs ${SLACK_COST} s`,
        act: () => this.feed(),
      });
    }
    this.setHud(`LIFT ${this.rises}/${NEED} - ${this.taut ? 'TAUT - feed!' : `SLACK - feed costs ${SLACK_COST} s`} - ${Math.ceil(this.rideT)}s`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, rises: this.rises, taut: this.taut, rideT: Math.ceil(this.rideT) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.ring?.remove(); this.ring = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.glassMat.dispose();
    delete (this.game as any).downtownGlassLift;
  }
}

const _audioPos = new THREE.Vector3();
