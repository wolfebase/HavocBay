/**
 * S3675 Neon Strip chase crossing - the siren is the getaway.
 * Pavement 12 m north of the z = 328 avenue at 340, 316 (ground y 0).
 * A fleeing car and a cop car thread the avenue; the cop only loses the
 * tail while its siren strobes, so you slip a marker on the strobe, never
 * on the corner. Auto-starts every 7 real minutes, 19:00-02:00, 60-90 s.
 * Hold 1 s at the marker on a strobe for PAY.petty; a quiet slip costs
 * 10 s. Six strobe slips bank PAY.job and add 15 heat.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 340, CZ = 316;
const ROAD_Z = 328;
const NEAR = 300;
const NEED = 6, PENALTY_S = 10, HEAT = 15, REPEAT_S = 420;
const PINK = 0xff2fa8, CYAN = 0x22d8ff, WARM = 0xffe6b8;
const _c = new THREE.Color();

function tinted(g: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const geo = g.toNonIndexed();
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.setHex(color);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, color: number) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  parts.push(tinted(g, color));
}

export class StripChaseCrossing implements System {
  static anchor = { x: CX, z: CZ, r: 45 };

  private group = new THREE.Group();
  private ring!: InstHandle;
  private pips: InstHandle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff2fa8', size: 9 };
  private boardMat = mats.unique({ color: 0x111111, emissive: 0xff2244, emissiveIntensity: 2.2 });
  private flee: Vehicle | null = null;
  private cop: Vehicle | null = null;
  private ped: CharacterModel | null = null;
  private active = false;
  private timeLeft = 0;
  private slips = 0;
  private strobe = false;
  private strobeAcc = 0;
  private nextAuto = 420;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).stripChaseCrossing = this;
    this.group.name = 'strip-chase-crossing';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.6, color: PINK, owner: this.group });
    for (let i = 0; i < NEED; i++) {
      const h = inst.add('orb', { x: CX - 2.5 + i, y: 1.15, z: CZ - 2.2, scale: 0.28, color: 0x333333, owner: this.group });
      this.pips.push(h);
    }
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 2.4, text: 'CHASE', color: PINK });
    props.add(this.group, 'lamp', { x: CX - 3.5, z: CZ - 1 });
    props.add(this.group, 'floodlight', { x: CX + 5, z: CZ + 3 });
    props.add(this.group, 'sign', { x: CX - 3.5, z: CZ + 2.5, text: 'SLIP\nON STROBE', color: CYAN });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb8dd;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    try {
      this.ped = new CharacterModel(MODELS.woman);
      this.ped.applyLook(randomLook('beach', true, () => 0.3));
      this.ped.object.position.set(CX + 4, 0, CZ - 2);
      this.ped.object.rotation.y = Math.PI;
      this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
      this.group.add(this.ped.object);
    } catch { this.ped = null; }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 9, 0.16, 4.4, CX, 0.08, CZ, 0x1c1e24);
    box(parts, 9, 0.06, 0.35, CX, 0.19, CZ + 2.1, PINK);
    box(parts, 9, 0.06, 0.35, CX, 0.19, CZ - 2.1, CYAN);
    box(parts, 0.35, 0.06, 4.4, CX - 4.4, 0.19, CZ, WARM);
    box(parts, 0.35, 0.06, 4.4, CX + 4.4, 0.19, CZ, WARM);
    // Marker totem the player works at.
    box(parts, 0.3, 3.4, 0.3, CX, 1.88, CZ, 0x22252a);
    box(parts, 1.2, 1.0, 0.36, CX, 3.9, CZ, 0x1c1f24);
    box(parts, 1.4, 0.14, 0.44, CX, 4.5, CZ, PINK);
    box(parts, 1.4, 0.14, 0.44, CX, 3.3, CZ, CYAN);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const merged = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    merged.castShadow = false;
    merged.receiveShadow = true;
    merged.matrixAutoUpdate = false;
    merged.updateMatrix();
    merged.userData.hero = true;
    this.group.add(merged);
    const board = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.55, 0.06), this.boardMat);
    board.position.set(CX, 3.9, CZ + 0.22);
    board.castShadow = false;
    this.group.add(board);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, slips: this.slips, strobe: this.strobe, timeLeft: Math.ceil(this.timeLeft), busy: this.busy() };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private inWindow(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 19 || h < 2;
  }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    this.spawnPair();
    if (!this.flee || !this.cop) { this.active = false; return; }
    this.active = true;
    this.timeLeft = 60 + Math.floor(Math.random() * 31);
    this.slips = 0;
    this.strobeAcc = 0;
    this.setPips();
    this.game.bus.emit('mission', { kind: 'start', id: 'strip-chase-crossing', text: 'Neon Strip chase crossing - slip on the strobe' });
    this.game.hud.toast('CHASE CROSSING', `Sirens on the avenue - ${NEED} strobe slips, ${Math.ceil(this.timeLeft)}s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.endRun(false, 'Chase crossing called off'); }

  private spawnPair() {
    this.clearCars();
    try {
      const fleeKind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
      const copKind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
      this.flee = this.game.spawnVehicle(fleeKind, new THREE.Vector3(240, 0.9, ROAD_Z - 6.4), Math.PI / 2, PINK);
      this.cop = this.game.spawnVehicle(copKind, new THREE.Vector3(258, 0.9, ROAD_Z + 6.4), Math.PI / 2, 0x2244cc);
    } catch { this.flee = null; this.cop = null; return; }
    if (!this.flee || !this.cop) { this.clearCars(); return; }
    this.flee.driver = 'ai'; this.flee.input.handbrake = false; this.flee.input.throttle = 0.85; this.flee.input.steer = 0; this.flee.headlightsOn = true;
    this.cop.driver = 'ai'; this.cop.input.handbrake = false; this.cop.input.throttle = 0.9; this.cop.input.steer = 0; this.cop.headlightsOn = true;
    this.cop.siren = true;
  }

  private clearCars() {
    for (const v of [this.flee, this.cop]) {
      if (!v || v.destroyed || this.game.player?.vehicle === v) continue;
      try { v.input.throttle = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
    }
    this.flee = null;
    this.cop = null;
  }

  private setPips() {
    for (let i = 0; i < this.pips.length; i++) this.pips[i].setColor(i < this.slips ? PINK : 0x333333);
  }

  private endRun(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.clearCars();
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'Neon Strip chase crossing banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'strip-chase-crossing', text: 'Chase crossing banked' });
      try { this.game.wanted.addHeat(HEAT); } catch { /* wanted optional */ }
      this.game.hud.toast('CROSSING BANKED', `${NEED} strobe slips - +${PAY.job} dollars, heat +${HEAT}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'strip-chase-crossing', text: why });
      this.game.hud.toast('CHASE CROSSING OVER', why);
    }
  }

  private slip() {
    if (!this.active) return;
    if (this.strobe) {
      this.slips++;
      this.setPips();
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'Strobe slip' });
      this.game.hud.toast('STROBE SLIP', `${this.slips} of ${NEED} - +${PAY.petty} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.slips >= NEED) this.endRun(true, '');
    } else {
      this.timeLeft -= PENALTY_S;
      this.game.hud.toast('QUIET SLIP', `Siren not strobing - -${PENALTY_S}s`);
      if (this.timeLeft <= 0) this.endRun(false, `Quiet slips used up the clock at ${this.slips} of ${NEED}`);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !camFar;
    if (camFar) { this.setHud(''); return; }

    if (!this.active && this.inWindow() && this.game.time >= this.nextAuto && !this.game.dead) {
      this.nextAuto = this.game.time + REPEAT_S;
      this.start();
    }

    // Strobe phase at 10 Hz only while live: 0.5 s on, 0.5 s off.
    if (this.active) {
      this.strobeAcc += d;
      if (this.strobeAcc >= 0.1) {
        this.strobeAcc = 0;
        this.strobe = Math.floor(this.game.time * 2) % 2 === 0;
      }
      this.boardMat.emissive.setHex(this.strobe ? 0xff2244 : 0x2266ff);
      this.boardMat.emissiveIntensity = this.strobe ? 2.6 : 1.2;
      this.ring.setColor(this.strobe ? 0xff2244 : 0x2266ff);
      this.timeLeft -= d;
      this.game.frameBlips.push(this.blip);
      if (this.timeLeft <= 0) { this.endRun(false, `Time ran out at ${this.slips} of ${NEED}`); return; }
      // Keep the chase threading past: recycle the pair once east of the strip.
      if (this.flee && !this.flee.destroyed && this.flee.position.x > 470) this.spawnPair();
      else if (!this.flee || !this.cop || this.flee.destroyed || this.cop.destroyed) this.endRun(false, 'The chase broke up');
    } else {
      this.strobe = false;
      this.boardMat.emissive.setHex(PINK);
      this.boardMat.emissiveIntensity = 1.4 + Math.sin(this.game.time * 3) * 0.5;
      this.ring.setColor(PINK);
    }

    if (this.ped && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 14400) this.ped.update(d);

    const p = this.game.player?.position;
    if (!p || this.game.dead) { this.setHud(''); return; }
    const nearTotem = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 42.25;
    if (!nearTotem || this.game.player.vehicle) { this.setHud(''); return; }

    if (!this.active) {
      (this.game as any).interact?.offer({
        id: 'strip-chase-join', x: CX, y: 1, z: CZ, r: 6.5, priority: 8,
        label: `Join the chase crossing - ${NEED} strobe slips`,
        act: () => this.start(),
      });
      this.setHud(`CHASE CROSSING - ${NEED} STROBE SLIPS`);
      return;
    }
    (this.game as any).interact?.offer({
      id: 'strip-chase-slip', x: CX, y: 1, z: CZ, r: 6.5, priority: 8, hold: 1,
      label: this.strobe ? `Slip the marker - STROBE - ${this.slips + 1}/${NEED}` : `Slip the marker - QUIET - ${this.slips + 1}/${NEED}`,
      act: () => this.slip(),
    });
    this.setHud(`${this.slips}/${NEED} STROBE SLIPS - ${Math.ceil(this.timeLeft)}s - SIREN ${this.strobe ? 'STROBING' : 'QUIET'}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCars();
    this.ped = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry?.dispose(); });
    this.boardMat.dispose();
    this.ring.remove();
    for (const h of this.pips) h.remove();
    this.pips.length = 0;
    this.hud?.remove();
    delete (this.game as any).stripChaseCrossing;
  }
}
