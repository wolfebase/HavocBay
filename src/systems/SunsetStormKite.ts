/**
 * S4292 - Sunset Storm Kite, the gust-band rebuild. The gust IS the climb:
 * a storm kite only rises while the gust band sweeps the sand, so you climb
 * the gust, never the calm. One offer starts a 150 s climb for PAY.petty;
 * tap to climb only while the gust band sweeps over the anchor. 6 clean
 * climbs pay PAY.job; a calm climb costs 10 s, and 3 calm climbs (or running
 * the clock out) drag the kite to the surf for +15 heat.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -287, CZ = 560, NEAR = 300, GY = -0.2;
const FLIGHT_S = 150, LIFTS_NEEDED = 6, LULL_COST = 10, LULLS_MAX = 3;
const FRONT_HALF = 22, FRONT_WINDOW = 5, FRONT_PERIOD = 12;
const _v = new THREE.Vector3(), _dir = new THREE.Vector3(), _q = new THREE.Quaternion(), _up = new THREE.Vector3(0, 1, 0);

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}
function diamond(w: number, h: number, hex: number, zOff: number): THREE.BufferGeometry {
  const P: number[] = [];
  const tri = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => { P.push(ax, ay, zOff, bx, by, zOff, cx, cy, zOff); };
  tri(0, h, w, 0, 0, 0); tri(w, 0, 0, -h, 0, 0); tri(0, -h, -w, 0, 0, 0); tri(-w, 0, 0, h, 0, 0);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(P), 3));
  g.computeVertexNormals(); return tint(g, hex);
}

export class SunsetStormKite implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private ring!: InstHandle;
  private frontRing!: InstHandle;
  private gustBand!: InstHandle;
  private kite!: THREE.Mesh;
  private line!: THREE.Mesh;
  private frontLamp!: THREE.Mesh;
  private glow = mats.unique({ color: 0x0c2a33, emissive: 0x35e0ff, emissiveIntensity: 0.5, roughness: 0.4 });
  private myGeos: THREE.BufferGeometry[] = [];
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ff5a3d', size: 9, job: true };
  private disposed = false;
  private live = false;
  private left = 0; private lifts = 0; private lulls = 0;
  private alt = 3.2; private frontOn = false; private lastFrontOn = false;
  private frontZ = CZ - FRONT_HALF; private phase = 0;
  private wxHeld: string | null = null; private autoHeld: boolean | null = null;

  constructor(private game: Game) {
    (game as any).sunsetStormKite = this;
    this.group.name = 'sunset-storm-kite';
    this.runGroup.name = 'sunset-storm-kite-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    // At rest: only the STORM sign and one ring of at most 3 m.
    props.add(this.group, 'neon', { x: CX, y: GY + 3.6, z: CZ - 5, rotY: Math.PI, text: 'STORM', color: 0x35e0ff });
    props.add(this.runGroup, 'lamp', { x: CX - 7, y: GY, z: CZ + 4, rotY: Math.PI / 2, color: 0x35e0ff });
    props.add(this.runGroup, 'floodlight', { x: CX + 6, y: GY, z: CZ + 5, rotY: -Math.PI / 2, color: 0xff5a3d });
    props.add(this.runGroup, 'stall', { x: CX - 8, y: GY, z: CZ - 3, rotY: Math.PI / 2, text: 'KITE RIG', color: 0xff5a3d });
    props.add(this.runGroup, 'barrier', { x: CX + 4, y: GY, z: CZ - 6, rotY: Math.PI / 2, color: 0xff5a3d });
    props.add(this.runGroup, 'cones', { x: CX - 3.5, y: GY, z: CZ + 7, rotY: 0, color: 0xff6a2a });
    this.ring = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ, scale: 2.6, color: 0xff5a3d, owner: this.group });
    this.frontRing = inst.add('ring', { x: CX, y: GY + 0.08, z: this.frontZ, scale: 11, color: 0x35e0ff, owner: this.group });
    this.frontRing.setVisible(false);
    this.gustBand = inst.add('disc', { x: CX, y: GY + 0.07, z: this.frontZ, scale: 6, color: 0x35e0ff, owner: this.group });
    this.gustBand.setVisible(false);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const vertexMat = mats.std({ vertexColors: true, roughness: 0.7 });
    // Hero: gust rail along the sand, sand anchor board, lamp pole, display stand.
    const hp: THREE.BufferGeometry[] = [];
    part(hp, new THREE.BoxGeometry(0.5, 0.28, FRONT_HALF * 2 + 2), 0x8a5a3a, CX - 3, 0.14, CZ);
    for (let i = -2; i <= 2; i++) {
      part(hp, new THREE.BoxGeometry(0.45, 0.45, 0.45), 0x6b4a2f, CX - 3, 0.22, CZ + i * 10);
      part(hp, new THREE.CylinderGeometry(0.07, 0.07, 1.1, 6), 0xff5a3d, CX - 3, 0.7, CZ + i * 10);
    }
    part(hp, new THREE.BoxGeometry(1.6, 0.22, 1.6), 0x9a6a42, CX, 0.11, CZ);
    part(hp, new THREE.BoxGeometry(0.5, 0.5, 0.5), 0xff5a3d, CX, 0.35, CZ);
    part(hp, new THREE.CylinderGeometry(0.09, 0.13, 4.4, 8), 0x2b3a44, CX - 3, 2.2, CZ - FRONT_HALF);
    part(hp, new THREE.CylinderGeometry(0.42, 0.5, 0.35, 10), 0x1c262e, CX - 3, 0.18, CZ - FRONT_HALF);
    part(hp, new THREE.BoxGeometry(1.2, 0.12, 0.12), 0x2b3a44, CX - 3, 4.35, CZ - FRONT_HALF, 0, 0, 0.12);
    const hg = mergeGeometries(hp, false); hp.forEach((g) => g.dispose());
    if (hg) { this.myGeos.push(hg); const m = new THREE.Mesh(hg, vertexMat); m.castShadow = false; m.receiveShadow = true; m.position.y = GY; this.runGroup.add(m); }
    // Front lamp: rides the gust front down the rail, pulses on the one unique emissive material.
    const lg = new THREE.SphereGeometry(0.34, 12, 10); this.myGeos.push(lg);
    this.frontLamp = new THREE.Mesh(lg, this.glow); this.frontLamp.castShadow = false; this.frontLamp.frustumCulled = false;
    this.frontLamp.position.set(CX - 3, 4.7, this.frontZ);
    this.runGroup.add(this.frontLamp);
    // Coral kite front, turquoise back, spars and fin. One merged mesh, one material.
    const kp: THREE.BufferGeometry[] = [];
    kp.push(diamond(4.2, 3.1, 0xff5a3d, 0));
    kp.push(diamond(4.2, 3.1, 0x35e0ff, 0.28));
    part(kp, new THREE.CylinderGeometry(0.09, 0.09, 7.4, 6), 0x222222, 0, 0, 0.14, 0, 0, Math.PI / 2);
    part(kp, new THREE.CylinderGeometry(0.08, 0.08, 6.2, 6), 0x222222, 0, 0, 0.14);
    part(kp, new THREE.BoxGeometry(0.55, 0.55, 0.55), 0xffd23f, 0, 3.3, 0.14);
    const kg = mergeGeometries(kp, false); kp.forEach((g) => g.dispose());
    if (!kg) return;
    this.myGeos.push(kg);
    this.kite = new THREE.Mesh(kg, mats.std({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide }));
    this.kite.castShadow = false; this.kite.frustumCulled = false;
    this.kite.position.set(CX + 6.5, GY + this.alt, CZ - 4);
    this.runGroup.add(this.kite);
    // Line: unit cylinder, scaled/oriented each frame from anchor to kite.
    const ug = new THREE.CylinderGeometry(0.035, 0.035, 1, 6); this.myGeos.push(ug);
    this.line = new THREE.Mesh(ug, this.glow); this.line.castShadow = false; this.line.frustumCulled = false;
    this.runGroup.add(this.line);
  }

  private windScale(): number {
    const w = (this.game as any).weather;
    if (w?.wind) { const s = Math.hypot(w.wind.x, w.wind.z); return Math.max(0.7, Math.min(1.3, s / 11)); }
    return 1;
  }

  private holdWeather() {
    try {
      const w = (this.game as any).weather;
      this.wxHeld = typeof w?.name === 'string' ? w.name : null;
      this.autoHeld = typeof w?.auto === 'boolean' ? w.auto : null;
      if (w) w.auto = false;
      if (this.wxHeld !== null && w?.setWeather) w.setWeather('storm', true);
    } catch { this.wxHeld = null; this.autoHeld = null; }
  }

  private releaseWeather() {
    try {
      const w = (this.game as any).weather;
      if (this.autoHeld !== null && w) w.auto = this.autoHeld;
      if (this.wxHeld !== null && w?.setWeather) w.setWeather(this.wxHeld, false);
    } catch { /* ignore */ }
    this.wxHeld = null; this.autoHeld = null;
  }

  private ensureCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(-296, GY + 0.9, 558), -Math.PI / 2, 0xff5a3d);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }
  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
  }
  private hideRun() { this.runGroup.visible = false; this.frontRing.setVisible(false); this.gustBand.setVisible(false); this.removeCar(); }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'kite flight entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.holdWeather();
    this.runGroup.visible = true; this.frontRing.setVisible(true); this.gustBand.setVisible(true);
    this.ensureCar();
    this.live = true; this.left = FLIGHT_S; this.lifts = 0; this.lulls = 0; this.alt = 3.2;
    this.phase = 0; this.frontZ = CZ - FRONT_HALF; this.lastFrontOn = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-storm-kite', text: 'Climb only while the gust band sweeps the sand - 6 clean climbs' });
    this.game.hud.toast('GUST BAND CLIMB', `Tap to climb only while the gust band sweeps - 6 climbs pays ${PAY.job} dollars`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
  }

  private lift() {
    if (!this.live) return;
    if (this.frontOn) {
      this.lifts++;
      this.alt += 2.2;
      this.game.hud.toast(`CLEAN CLIMB ${this.lifts}/${LIFTS_NEEDED}`, this.lifts >= LIFTS_NEEDED ? 'The kite is riding the gust!' : 'Climbing the gust - wait for the next sweep');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
      if (this.lifts >= LIFTS_NEEDED) this.finish();
    } else {
      this.lulls++; this.left -= LULL_COST;
      this.game.hud.toast('CALM CLIMB', `${LULLS_MAX - this.lulls} calm climb${LULLS_MAX - this.lulls === 1 ? '' : 's'} left before the surf - ${LULL_COST} seconds gone`);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
      if (this.lulls >= LULLS_MAX) this.lostToSurf();
      else if (this.left <= 0) this.lostToSurf();
    }
  }

  private finish() {
    this.live = false; this.releaseWeather(); this.hideRun();
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'sunset storm kite gust front' });
    this.game.hud.toast('GUST MASTERED', `+${PAY.job} dollars - 6 clean climbs`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
    this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-storm-kite' });
    this.setHud('');
  }

  private lostToSurf() {
    this.live = false; this.releaseWeather(); this.hideRun();
    try { this.game.wanted.addHeat(15); } catch { /* heat optional */ }
    this.game.hud.toast('KITE LOST TO THE SURF', '+15 heat - climb the gust, not the calm');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
    this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-storm-kite' });
    this.setHud('');
  }

  stop() {
    if (!this.live) return;
    this.live = false; this.releaseWeather(); this.hideRun(); this.setHud('');
    this.game.hud.toast('KITE STOWED', 'The kite is back on the sand');
  }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const pNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 81;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    this.game.frameBlips.push(this.blip);
    if (!this.live) {
      this.runGroup.visible = false;
      this.frontRing.setVisible(false);
      this.gustBand.setVisible(false);
      if (pNear && onFoot) {
        (this.game as any).interact?.offer({ id: 'sunset-storm-kite-start', x: CX, y: 1, z: CZ, r: 9, priority: 4,
          label: `Climb the gust band - ${PAY.petty} dollars entry, 6 climbs pays ${PAY.job}`, act: () => this.start() });
        this.setHud(`STORM KITE - climb only on the gust, ${PAY.job} dollars`);
      } else this.setHud('');
      return;
    }
    this.runGroup.visible = true;
    this.left -= dt;
    if (this.left <= 0) { this.lostToSurf(); return; }
    // The front sweeps the rail: triangle wave, sped up by real weather wind.
    this.phase = (this.phase + dt * this.windScale() / FRONT_PERIOD) % 2;
    this.frontZ = this.phase < 1 ? CZ - FRONT_HALF + this.phase * 2 * FRONT_HALF : CZ + FRONT_HALF - (this.phase - 1) * 2 * FRONT_HALF;
    this.frontOn = Math.abs(this.frontZ - CZ) < FRONT_WINDOW;
    if (this.frontOn !== this.lastFrontOn) {
      this.lastFrontOn = this.frontOn;
      this.frontRing.setColor(this.frontOn ? 0xffd23f : 0x35e0ff);
    }
    if (pNear && onFoot) {
      (this.game as any).interact?.offer({ id: 'sunset-storm-kite-lift', x: CX, y: 1, z: CZ, r: 8, priority: 6,
        label: this.frontOn ? `CLIMB ON THE GUST - ${this.lifts}/${LIFTS_NEEDED}` : `Wait for the gust - climb ${this.lifts}/${LIFTS_NEEDED} (calm climb -${LULL_COST}s)`,
        act: () => this.lift() });
    }
    this.setHud(`KITE ${this.lifts}/${LIFTS_NEEDED} - ${Math.ceil(this.left)}s - ${this.frontOn ? 'GUST ON YOU - CLIMB!' : 'WAIT FOR THE GUST'}`);
    // Gust band, ring and lamp sweep the rail, then clear; the lamp pulses only on the gust.
    this.frontRing.set(CX, GY + 0.08, this.frontZ, 11);
    this.gustBand.set(CX, GY + 0.07, this.frontZ, 6);
    this.gustBand.setColor(this.frontOn ? 0xffd23f : 0x35e0ff);
    this.frontLamp.position.set(CX - 3, GY + 4.7, this.frontZ);
    this.glow.emissiveIntensity = this.frontOn ? 2.2 + Math.sin(this.game.time * 12) * 0.8 : 0.6;
    // Kite + line: surges with each clean lift, droops in the lull.
    const t = this.game.time;
    const amp = this.frontOn ? 1.7 : 0.45;
    const wantAlt = 3.2 + this.lifts * 2.2 + (this.frontOn ? 1.2 : 0);
    this.alt += (wantAlt - this.alt) * Math.min(1, dt * 1.6);
    this.kite.position.set(CX + 6.5 + this.lifts * 1.1 + Math.sin(t * 0.7) * amp, GY + Math.max(0.9, this.alt), CZ - 4 + Math.cos(t * 0.53) * amp * 0.7);
    this.kite.rotation.set(Math.sin(t * 0.8) * 0.12, Math.sin(t * 0.4) * 0.5 + (this.frontOn ? 0.4 : 0), Math.sin(t * 0.6) * 0.1);
    _v.set(CX, GY + 1.1, CZ);
    _dir.subVectors(this.kite.position, _v);
    const len = _dir.length(); _dir.normalize();
    this.line.position.copy(_v).addScaledVector(_dir, len / 2);
    _q.setFromUnitVectors(_up, _dir);
    this.line.quaternion.copy(_q);
    this.line.scale.set(1, len, 1);
  }

  busy(): boolean { return this.live; }
  debug() { return { active: this.live, visible: this.group.visible, climbs: this.lifts, lifts: this.lifts, lulls: this.lulls, gustOn: this.frontOn, frontOn: this.frontOn, frontZ: Math.round(this.frontZ), timeLeft: Math.max(0, Math.round(this.left)) }; }

  dispose() {
    this.disposed = true;
    if (this.live) { this.live = false; this.releaseWeather(); }
    this.runGroup.visible = false;
    this.removeCar();
    this.ring.remove();
    this.frontRing.remove();
    this.gustBand.remove();
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.glow.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.lastHud = '';
    delete (this.game as any).sunsetStormKite;
  }
}
