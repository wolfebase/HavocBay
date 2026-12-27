/**
 * S4072 - Banner Bearers: the chain is the game. One green banner front
 * on the pavement west of street x = -82 at (-94, 99), one pole row and
 * one wave rail in a single merged mesh, one parked car at the kerb.
 * A 120 s show costs PAY.petty. Tug a banner only while the row is
 * slack: a ripple runs pole to pole and counts clean; a tug on a taut
 * row costs 10 s. Six clean ripples bank PAY.job. At rest only the
 * WAVE neon, the front and one small ring show.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -94, CZ = 99;
const NEAR = 300;
const DURATION = 120;
const NEED = 6;
const TAUT_COST = 10;
const CYCLE_S = 12, SLACK_S = 7;
const COOLDOWN = 20;
const POLES = 8;
const POLE_X = CX - 0.6;
const GREEN = 0x1f8a4a, GOLD = 0xd8a02a, STONE = 0x9a9488, DARK = 0x22262c;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}
function poleZ(i: number): number { return CZ - 3.85 + i * 1.1; }

export class BannerBearers implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private cloth: THREE.Mesh[] = [];
  private clothGeos: THREE.BufferGeometry[] = [];
  private frontLamp!: THREE.Mesh;
  private lampMat = mats.unique({ color: 0x2a1c08, emissive: GOLD, emissiveIntensity: 0.5, roughness: 0.4 });
  private ring!: InstHandle;
  private orbs!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#d8a02a', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private clean = 0;
  private cycleT = 0;
  private rippleT = -1;
  private cooldown = 0;
  private acc = 0;
  private crowdNear = 0;
  private geos: THREE.BufferGeometry[] = [];
  private car: Vehicle | null = null;
  private vcMat = mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 });

  constructor(private game: Game) {
    (game as any).bannerBearers = this;
    this.group.name = 'banner-bearers';
    this.buildFront();
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.6, color: GOLD, owner: this.group });
    this.orbs = inst.batch('orb', POLES, { owner: this.group, base: new THREE.Matrix4().makeScale(0.3, 0.3, 0.3) });
    this.orbs.visible = false;
    this.spawnParkedCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9ad;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endShow(false, 'You went down mid-show'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'banner-bearers', name: 'BANNER', glyph: 'B', bg: '#1f8a4a',
        rows: () => [
          { t: 'Banner Bearers', s: this.active ? `${this.clean}/${NEED} ripples - ${Math.ceil(Math.max(0, this.timeLeft))}s - ${this.slack() ? 'ROW SLACK' : 'ROW TAUT'}` : `Start a show - ${PAY.petty} dollars, ${NEED} ripples pay ${PAY.job} dollars`, c: '#d8a02a' },
          { t: 'Start the show', s: this.active ? 'Show live' : `Cost ${PAY.petty} dollars`, act: () => this.startShow() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private spawnParkedCar() {
    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : Object.keys(VEHICLE_SPECS)[0];
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(-88.5, 0.9, CZ + 4), 0, GOLD);
      v.driver = null; v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(2.2, 0.3, 8.6), STONE, CX - 0.3, 0.15, CZ);
    part(parts, new THREE.BoxGeometry(1.8, 0.18, 8.2), 0xb5ad9e, CX - 0.3, 0.38, CZ);
    for (let i = 0; i < POLES; i++) {
      const z = poleZ(i);
      part(parts, new THREE.CylinderGeometry(0.07, 0.09, 3.7, 8), 0x8a939c, POLE_X, 1.85, z);
      part(parts, new THREE.BoxGeometry(0.22, 0.18, 0.22), GOLD, POLE_X, 3.78, z);
      part(parts, new THREE.BoxGeometry(0.2, 0.5, 0.2), DARK, POLE_X, 0.25, z);
    }
    for (let i = 0; i < POLES - 1; i++) {
      const mid = (poleZ(i) + poleZ(i + 1)) / 2;
      const wave = Math.sin(i * 1.4) * 0.18;
      part(parts, new THREE.BoxGeometry(0.1, 0.14, 1.24), GOLD, POLE_X, 3.62 + wave, mid, Math.sin(i * 1.4) * 0.28);
    }
    part(parts, new THREE.BoxGeometry(0.14, 3.1, 7.9), GREEN, CX + 0.35, 2.0, CZ);
    part(parts, new THREE.BoxGeometry(0.18, 3.1, 0.5), GOLD, CX + 0.35, 2.0, CZ - 3.7);
    part(parts, new THREE.BoxGeometry(0.18, 3.1, 0.5), GOLD, CX + 0.35, 2.0, CZ + 3.7);
    part(parts, new THREE.BoxGeometry(0.18, 0.35, 7.9), GOLD, CX + 0.35, 3.42, CZ);
    part(parts, new THREE.BoxGeometry(0.18, 0.35, 7.9), GOLD, CX + 0.35, 0.58, CZ);
    part(parts, new THREE.BoxGeometry(0.5, 0.4, 1.2), DARK, CX - 1.1, 0.35, CZ + 2.6);
    part(parts, new THREE.BoxGeometry(1.1, 0.32, 0.9), STONE, CX - 1.1, 0.72, CZ + 2.6);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, this.vcMat);
      mesh.name = 'banner-front'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    for (let i = 0; i < POLES; i++) {
      const g = tint(new THREE.BoxGeometry(0.08, 1.0, 1.0).toNonIndexed(), i % 2 ? GOLD : GREEN);
      this.clothGeos.push(g);
      const m = new THREE.Mesh(g, this.vcMat);
      m.position.set(POLE_X + 0.18, 3.0, poleZ(i));
      m.castShadow = false;
      this.group.add(m);
      this.cloth.push(m);
    }
    const lampGeo = new THREE.BoxGeometry(0.7, 0.3, 0.18);
    this.geos.push(lampGeo);
    this.frontLamp = new THREE.Mesh(lampGeo, this.lampMat);
    this.frontLamp.position.set(CX + 0.6, 3.85, CZ);
    this.frontLamp.castShadow = false;
    this.group.add(this.frontLamp);
    props.add(this.group, 'neon', { x: CX + 0.55, y: 3.5, z: CZ, rotY: Math.PI / 2, text: 'WAVE', color: GREEN });
    props.add(this.group, 'floodlight', { x: CX - 3.2, z: CZ - 4.2, rotY: Math.PI / 4, color: GOLD });
    props.add(this.group, 'lamp', { x: CX + 2, z: CZ + 5, color: 0xffd9a0 });
    props.add(this.group, 'stall', { x: CX - 4.2, z: CZ + 5.2, rotY: Math.PI / 2, text: 'WAVE', color: GREEN });
    props.add(this.group, 'sign', { x: CX + 2.4, z: CZ - 3.6, rotY: Math.PI / 2, text: 'TUG WHEN SLACK', color: GOLD });
    props.add(this.group, 'cones', { x: CX - 1.4, z: CZ - 5, rotY: Math.PI / 2, color: 0xff6a2a });
  }

  private slack(): boolean { return this.cycleT < SLACK_S && this.rippleT < 0; }

  private startShow() {
    if (this.disposed || this.active || this.cooldown > 0 || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 8) { this.game.hud.toast('BANNER BEARERS', 'Go to the WAVE sign first'); return; }
    if (!charge(this.game, PAY.petty, 'banner bearers show')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start`); return; }
    this.active = true; this.timeLeft = DURATION; this.clean = 0; this.cycleT = 0; this.rippleT = -1; this.acc = 0;
    if (!this.car || this.car.destroyed) this.spawnParkedCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'banner-bearers', text: `${NEED} clean ripples - tug only while the row is slack` });
    this.game.hud.toast('WAVE SHOW LIVE', `Slack ripples only - ${NEED} pay ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private tug() {
    if (!this.active) return;
    if (this.rippleT >= 0) { this.game.hud.toast('RIPPLE RUNNING', 'Let it finish the row'); return; }
    if (!this.slack()) {
      this.timeLeft = Math.max(0, this.timeLeft - TAUT_COST);
      this.lampMat.emissiveIntensity = 2.5;
      this.game.hud.toast('TAUT TUG', `Row is taut - -${TAUT_COST} s. Wait for slack`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 }); } catch { /* optional */ }
      if (this.timeLeft <= 0) this.endShow(false, 'Out of time on a taut tug');
      return;
    }
    this.rippleT = 0;
    this.game.hud.toast('RIPPLE!', 'The wave runs the row');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
  }

  private finishShow() {
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'banner bearers show complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'banner-bearers', text: `${NEED} clean ripples - +${PAY.job} dollars` });
    this.game.hud.toast('SHOW BANKED!', `+${PAY.job} dollars - six clean ripples`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.7 }); } catch { /* optional */ }
    this.endShow(true);
  }

  private endShow(ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    this.rippleT = -1;
    this.orbs.visible = false;
    this.lampMat.emissiveIntensity = 0.5;
    this.setHud('');
    if (!ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'banner-bearers', text: why }); this.game.hud.toast('SHOW OVER', why); }
    this.cooldown = COOLDOWN;
  }

  start() { if (!this.active && this.cooldown <= 0) this.startShow(); }
  busy(): boolean { return this.active; }
  stop() { this.endShow(false, 'Show called off'); }

  private countCrowdNear(): number {
    const peds: { position?: THREE.Vector3 }[] = (this.game as any).pedestrians?.peds ?? [];
    let n = 0;
    for (let i = 0; i < peds.length && i < 40; i++) {
      const q = peds[i].position; if (!q) continue;
      if ((q.x - CX) ** 2 + (q.z - CZ) ** 2 < 49) n++;
    }
    return n;
  }

  private stepShow(dt: number) {
    this.timeLeft -= dt;
    this.cycleT = (this.cycleT + dt) % CYCLE_S;
    if (this.rippleT >= 0) {
      this.rippleT += dt;
      const head = this.rippleT / 0.3;
      for (let i = 0; i < POLES; i++) {
        const d = head - i;
        const y = 4.0 + Math.exp(-d * d * 0.35) * 0.55;
        _m.makeTranslation(POLE_X, y, poleZ(i));
        this.orbs.setMatrixAt(i, _m);
        this.orbs.setColorAt(i, _c.setHex(d > -1 && d < POLES ? (i % 2 ? GOLD : 0x3cdc5a) : GREEN));
      }
      this.orbs.visible = true;
      if (this.rippleT >= POLES * 0.3 + 0.25) {
        this.rippleT = -1;
        this.orbs.visible = false;
        this.clean++;
        if (this.clean >= NEED) { this.finishShow(); return; }
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'banner ripple' });
        this.game.hud.toast(`CLEAN RIPPLE ${this.clean}/${NEED}!`, `+${PAY.petty} dollars - the whole row sang`);
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
      }
    }
    for (let i = 0; i < POLES; i++) {
      const m = this.cloth[i]; if (!m) continue;
      if (this.rippleT >= 0) m.rotation.x = Math.sin(this.rippleT * 10 - i * 0.9) * 0.35;
      else m.rotation.x = Math.sin(this.game.time * 1.6 + i * 0.7) * (this.slack() ? 0.08 : 0.02);
    }
    this.lampMat.emissiveIntensity = this.rippleT >= 0 ? 1.8 + Math.sin(this.game.time * 8) * 0.6 : this.slack() ? 1.1 + Math.sin(this.game.time * 3) * 0.3 : 0.35;
    if (this.timeLeft <= 0) { this.endShow(false, `Out of time - ${this.clean}/${NEED} ripples`); return; }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear;
    if (!camNear) { if (this.active) this.stepShow(dt); this.setHud(''); return; }
    if (this.active) {
      this.acc += dt;
      if (this.acc >= 1) { this.acc = 0; this.crowdNear = this.countCrowdNear(); }
      this.stepShow(dt);
      if (!this.active) return;
      this.ring.set(CX, 0.06, CZ, 2.6);
      this.ring.setColor(this.slack() ? 0x3cdc5a : 0xff3b1a); this.ring.setVisible(true);
      this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip);
      if (this.car && !this.car.destroyed) { this.car.input.throttle = 0; this.car.input.steer = 0; this.car.input.handbrake = true; }
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'banner-tug', x: CX, y: 1, z: CZ, r: 6, priority: 6,
          label: this.rippleT >= 0 ? `RIPPLE RUNNING - ${this.clean}/${NEED} clean`
            : this.slack() ? `TUG ${this.clean + 1}/${NEED} - row slack! Tug it`
            : `TUG ${this.clean + 1}/${NEED} - row taut -${TAUT_COST}s, wait for slack`,
          act: () => this.tug(),
        });
      }
      const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
      this.setHud(this.slack()
        ? `WAVE ${this.clean}/${NEED} - ${mins}:${String(secs).padStart(2, '0')} - ROW SLACK - tug the banner!`
        : this.rippleT >= 0 ? `WAVE ${this.clean}/${NEED} - ${mins}:${String(secs).padStart(2, '0')} - RIPPLE RUNNING`
        : `WAVE ${this.clean}/${NEED} - ${mins}:${String(secs).padStart(2, '0')} - row taut - wait for slack`);
      return;
    }
    this.ring.set(CX, 0.06, CZ, 2.6 + Math.sin(this.game.time * 3) * 0.2);
    this.ring.setColor(GOLD); this.ring.setVisible(true);
    this.lampMat.emissiveIntensity = 0.5 + Math.sin(this.game.time * 2.5) * 0.15;
    for (let i = 0; i < POLES; i++) { const m = this.cloth[i]; if (m) m.rotation.x = Math.sin(this.game.time * 1.6 + i * 0.7) * 0.08; }
    this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
      if (this.cooldown <= 0) {
        (this.game as any).interact?.offer({
          id: 'banner-show-start', x: CX, y: 1, z: CZ, r: 8, priority: 4,
          label: `Start the wave show - ${PAY.petty} dollars, ${NEED} ripples pay ${PAY.job} dollars`,
          act: () => this.startShow(),
        });
        this.setHud('');
      } else this.setHud(`BANNER BEARERS - resting (${Math.ceil(Math.max(0, this.cooldown))}s)`);
    } else this.setHud('');
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, slack: this.slack(),
      clean: this.clean, need: NEED, ripple: this.rippleT >= 0,
      timeLeft: this.active ? Math.max(0, Math.round(this.timeLeft * 10) / 10) : 0,
      car: !!this.car, crowdNear: this.crowdNear, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.rippleT = -1;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    try { this.ring.remove(); } catch { /* already gone */ }
    try { this.orbs.dispose(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const g of this.clothGeos) g.dispose();
    this.lampMat.dispose();
    this.vcMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).bannerBearers;
  }
}
