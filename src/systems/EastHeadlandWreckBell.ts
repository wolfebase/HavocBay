/**
 * S3662 - The East Headland wreck bell. The bell is the tide: a wreck bell
 * only rings while the wave lifts its timber frame, so you ring on the lift,
 * not on the pull. One offer starts a 3-minute round for PAY.petty; hold 1 s
 * to ring on a lift for PAY.petty, a flat-wave ring costs 10 s. Six lift
 * rings pay PAY.job and a clean round clears 25 heat.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1489, CZ = -487;
const NEAR = 300;
const DURATION = 180;
const NEED = 6;
const HOLD_S = 1;
const LIFT_AT = 0.75; // sin(phase) above this: the wave is lifting the frame
const WAVE_PERIOD = 14; // seconds, shortened a little by weather wind
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return tint(n, hex);
}

export class EastHeadlandWreckBell implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private frameGroup = new THREE.Group();
  private bellPivot = new THREE.Group();
  private keeper: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private liftRing: InstHandle | null = null;
  private foam: InstHandle[] = [];
  private gy = 38.9;
  private live = false;
  private timeLeft = 0;
  private rings = 0; // lift rings banked
  private dirty = false;
  private phase = 0.4;
  private lift = false;
  private liftAmt = 0;
  private checkAcc = 0;
  private swingKick = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).eastHeadlandWreckBell = this;
    this.group.name = 'east-headland-wreck-bell';
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep 38.9 */ }
    this.game.gfx.scene.add(this.group);
    this.buildFrame();
    this.buildBell();
    this.buildKeeper();
    this.buildCar();
    this.buildDressing();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'wreckbell', name: 'WRECK BELL', glyph: 'B', bg: '#b8860b',
        rows: () => [
          { t: 'East Headland Wreck Bell', s: this.live ? `Lift rings ${this.rings}/${NEED} - ${Math.ceil(this.timeLeft)}s left` : 'Ring only while a wave lifts the frame', c: '#ffd23f' },
          { t: this.live ? 'Hold on a lift' : 'Start a bell round', s: this.live ? 'A flat-wave ring costs 10 s' : `${PAY.petty} dollars entry, ${NEED} lift rings pays ${PAY.job} dollars`, act: () => { if (!this.live) this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, rings: this.rings, lift: this.lift, liftAmt: Math.round(this.liftAmt * 100) / 100, timeLeft: this.live ? Math.ceil(this.timeLeft) : 0 };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return this.gy;
  }

  private buildFrame() {
    const mat = mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.25 });
    const p: THREE.BufferGeometry[] = [];
    const wood = 0x7a5230, darkWood = 0x54381f, iron = 0x2c3138, rope = 0xc9a86a, stone = 0x6b6f72;
    // stone footings and a low pad under the frame
    p.push(part(new THREE.BoxGeometry(3.4, 0.5, 3.4), 0, 0.25, 0, stone));
    for (const [dx, dz] of [[-1.3, -1.3], [1.3, -1.3], [-1.3, 1.3], [1.3, 1.3]] as const) {
      p.push(part(new THREE.BoxGeometry(0.8, 0.7, 0.8), dx, 0.35, dz, stone));
      p.push(part(new THREE.BoxGeometry(0.28, 3.1, 0.28), dx, 2.05, dz, wood)); // posts
      p.push(part(new THREE.BoxGeometry(0.42, 0.42, 0.42), dx, 3.7, dz, darkWood)); // post caps
    }
    // cross beams: two sides, top and mid, plus diagonal braces
    for (const dz of [-1.3, 1.3]) {
      p.push(part(new THREE.BoxGeometry(3.1, 0.34, 0.26), 0, 3.55, dz, darkWood));
      p.push(part(new THREE.BoxGeometry(3.1, 0.26, 0.22), 0, 2.0, dz, wood));
    }
    for (const dx of [-1.3, 1.3]) p.push(part(new THREE.BoxGeometry(0.26, 0.34, 3.1), dx, 3.55, 0, darkWood));
    for (const [dx, dz, rz] of [[-1.3, -1.3, 0.65], [1.3, -1.3, -0.65], [-1.3, 1.3, -0.65], [1.3, 1.3, 0.65]] as const)
      p.push(part(new THREE.BoxGeometry(0.2, 2.4, 0.2), dx, 2.0, dz, wood, 0, 0, rz));
    // slatted roof, tilted like a wreck's cap
    for (let i = 0; i < 5; i++) p.push(part(new THREE.BoxGeometry(3.3, 0.12, 0.42), 0, 4.05, -1.3 + i * 0.65, wood, 0, 0, 0.06));
    p.push(part(new THREE.BoxGeometry(0.3, 0.5, 3.3), -1.5, 4.1, 0, darkWood));
    p.push(part(new THREE.BoxGeometry(0.3, 0.5, 3.3), 1.5, 4.1, 0, darkWood));
    // bell yoke, hanging rope and iron anchor plates
    p.push(part(new THREE.BoxGeometry(1.6, 0.24, 0.24), 0, 3.42, 0, iron));
    p.push(part(new THREE.CylinderGeometry(0.05, 0.05, 0.5, 8), 0, 3.15, 0, rope));
    for (const dx of [-1.3, 1.3]) p.push(part(new THREE.BoxGeometry(0.5, 0.5, 0.5), dx, 0.7, -1.3, iron));
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.frameGroup.add(mesh);
    }
    this.frameGroup.position.set(CX, this.gy, CZ);
    this.frameGroup.rotation.y = 0.35;
    this.group.add(this.frameGroup);
    // lift marker ring on the headland under the frame
    this.liftRing = inst.add('ring', { x: CX, y: this.gy + 0.08, z: CZ, scale: 2.6, color: 0x8a6a20, owner: this.group });
    // foam rings marching down the slope eastward - the wave coming in
    for (let i = 0; i < 3; i++) {
      const x = CX + 8 + i * 7, z = CZ - 4 - i * 3;
      this.foam.push(inst.add('ring', { x, y: this.ground(x, z) + 0.08, z, scale: 2.2 + i * 0.8, color: 0x9fd8e8, owner: this.group }));
    }
  }

  private buildBell() {
    const mat = mats.std({ color: 0xc9962e, roughness: 0.35, metalness: 0.9 });
    const bell = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.62, 0.85, 16), mat);
    body.position.y = -0.55; body.castShadow = false;
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.6, 0.07, 8, 18), mat);
    rim.rotation.x = Math.PI / 2; rim.position.y = -0.96; rim.castShadow = false;
    const clapper = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), mats.std({ color: 0x3a2c12, roughness: 0.6, metalness: 0.6 }));
    clapper.position.y = -1.02; clapper.castShadow = false;
    bell.add(body, rim, clapper);
    this.bellPivot.position.set(0, 3.4, 0);
    this.bellPivot.add(bell);
    this.frameGroup.add(this.bellPivot);
  }

  private buildKeeper() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.57));
      m.object.position.set(CX + 3.2, this.ground(CX + 3.2, CZ + 3), CZ + 3);
      m.object.rotation.y = Math.atan2(CX - (CX + 3.2), CZ - (CZ + 3));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.keeper = m;
    } catch { this.keeper = null; }
  }

  private buildCar() {
    try {
      const x = CX - 7, z = CZ + 8;
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(x, this.ground(x, z) + 0.9, z), 0.6, 0x2a6fd8);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private buildDressing() {
    props.add(this.group, 'neon', { x: CX, y: this.gy + 4.2, z: CZ - 6, text: 'WRECK', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 6, z: CZ + 2 });
    props.add(this.group, 'floodlight', { x: CX + 6, z: CZ - 2, rotY: Math.PI });
    props.add(this.group, 'crates', { x: CX + 4.5, z: CZ - 4 });
  }

  private start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'east headland wreck bell')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.live = true; this.timeLeft = DURATION; this.rings = 0; this.dirty = false;
    this.phase = 0.4; this.checkAcc = 1; // first lift check at once
    this.game.bus.emit('mission', { kind: 'start', id: 'east-headland-wreck-bell', text: 'Ring the wreck bell on the lift - 6 lift rings' });
    this.game.hud.toast('WRECK BELL', `Ring on the lift - ${NEED} lift rings, ${PAY.job} dollars for a clean round`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 2, CZ) }); } catch { /* optional */ }
  }

  private ringBell() {
    if (!this.live) return;
    if (this.lift) {
      this.rings++;
      this.swingKick = 1;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'wreck bell - lift ring' });
      this.game.hud.toast('LIFT RING', `${this.rings} of ${NEED} - +${PAY.petty} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.7, position: new THREE.Vector3(CX, this.gy + 3, CZ) }); } catch { /* optional */ }
      if (this.rings >= NEED) this.finish();
    } else {
      this.dirty = true;
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      this.game.hud.toast('FLAT WAVE', 'No lift - 10 s lost, the bell barely moves');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 2, CZ) }); } catch { /* optional */ }
    }
  }

  private finish() {
    this.live = false;
    if (!this.dirty) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'wreck bell - clean round' });
      this.game.wanted.heat = Math.max(0, this.game.wanted.heat - 25);
      this.game.bus.emit('mission', { kind: 'pass', id: 'east-headland-wreck-bell' });
      this.game.hud.toast('BELL BANKED', `+${PAY.job} dollars, 25 heat cleared`);
    } else {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'wreck bell - dirty round' });
      this.game.bus.emit('mission', { kind: 'fail', id: 'east-headland-wreck-bell' });
      this.game.hud.toast('BELL BANKED', `+${PAY.petty} dollars, flat rings spoiled the clean bonus`);
    }
    this.setHud('');
  }

  private stop(_win: boolean) {
    if (!this.live) return;
    this.live = false;
    this.game.bus.emit('mission', { kind: 'fail', id: 'east-headland-wreck-bell' });
    this.game.hud.toast('ROUND LOST', 'The tide pulled the bell under');
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sampleLift() {
    // 10 Hz only, live only: weather wind shortens the wave a little.
    let wind = 0;
    const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    if (w) wind = Math.hypot(w.x, w.z);
    const period = Math.max(11, WAVE_PERIOD - wind * 0.3);
    this.phase = (this.phase + (Math.PI * 2 / period) * 0.1) % (Math.PI * 2);
    this.liftAmt = (Math.sin(this.phase) + 1) / 2;
    this.lift = Math.sin(this.phase) > LIFT_AT;
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    if (this.group.visible !== near) this.group.visible = near;
    if (!near) return;
    // The tide always moves; the lift flag is only re-checked at 10 Hz, live.
    if (!this.live) this.phase = (this.phase + d * (Math.PI * 2 / WAVE_PERIOD)) % (Math.PI * 2);
    this.liftAmt = this.live ? this.liftAmt : (Math.sin(this.phase) + 1) / 2;
    this.frameGroup.position.y = this.gy + Math.max(0, Math.sin(this.phase)) * 0.22;
    this.swingKick = Math.max(0, this.swingKick - d * 2.2);
    this.bellPivot.rotation.x = Math.sin(this.phase * 1.3) * 0.05 + this.swingKick * 0.35;
    this.bellPivot.rotation.z = Math.cos(this.phase * 0.9) * 0.05;
    if (this.liftRing) {
      this.liftRing.setVisible(true);
      if (this.live) this.liftRing.setColor(this.lift ? 0x3cdc5a : 0xffb400);
    }
    for (let i = 0; i < this.foam.length; i++) {
      const f = this.foam[i];
      if (!f) continue;
      f.setColor(((Math.sin(this.phase - i * 1.2) + 1) / 2 > 0.7) ? 0xffffff : 0x9fd8e8);
    }
    if (this.keeper && cam.distanceToSquared(this.keeper.object.position) < 120 * 120) this.keeper.update(dt);
    if (this.live) this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    if (!this.live) {
      if (interact && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36)
        interact.offer({ id: 'east-headland-wreck-bell-start', x: CX, y: this.gy + 1, z: CZ, r: 5, priority: 4, hold: 1, label: `Start the wreck bell - ${PAY.petty} dollars, ${NEED} lift rings`, act: () => this.start() });
      this.setHud((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49 ? `Ring the wreck bell on the lift - ${PAY.petty} dollars to start` : '');
      return;
    }
    this.timeLeft -= d;
    this.checkAcc += dt;
    if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.sampleLift(); }
    if (this.timeLeft <= 0) { this.stop(false); return; }
    this.setHud(`WRECK BELL ${this.rings}/${NEED} - ${Math.max(0, Math.ceil(this.timeLeft))}s left - ${this.lift ? 'LIFT! Ring now' : 'wait for the lift'}`);
    if (interact && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 16)
      interact.offer({ id: 'east-headland-wreck-bell-ring', x: CX, y: this.gy + 1, z: CZ, r: 4, priority: 8, hold: HOLD_S, label: this.lift ? 'RING ON THE LIFT!' : 'Hold to ring the bell', act: () => this.ringBell() });
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.liftRing?.remove(); this.liftRing = null;
    for (const f of this.foam) f.remove();
    this.foam.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).eastHeadlandWreckBell;
  }
}
