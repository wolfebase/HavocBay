/**
 * S1125 - Traffic Light Jam: run the reds, duck the cameras.
 * No dedicated TrafficLights system exists, so this builds fallback merged
 * signal gantries around (164, -41) with its own staggered light cycle.
 * Hours 17:00-23:00. An interact offer (vehicleOk) starts a 4-minute jam in
 * your own car: 4 blipped lights in order. Run a red over 10 m/s for PAY.petty
 * (over 15 m/s pays double); a light hit on green/amber pays half. Every
 * 20 s a speed camera flashes at the current light: if it is red you eat
 * -10 s and +25 heat - time your runs so the flash lands on green.
 * Finishing all 4 pays PAY.big. One inst lamp batch, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 164, CZ = -41;
// Start arch / home ring on the east sidewalk of the x=164 road (SX is 15 m
// east of the road line), so its legs and beam never stand over a lane.
const SX = CX + 15, SZ = CZ;
const ROUND_T = 240, OPEN_H = 17, CLOSE_H = 23, NEAR = 350;
const CROSS_R = 7, MIN_RED = 10, FAST_RED = 15, CAM_EVERY = 20, CAM_COST = 10, CAM_HEAT = 25;
const CYCLE = 24, GREEN_T = 9, AMBER_T = 3; // then red for the rest
// Start arch (164,-41) -> 4 lights around the rectangle, back to the start.
const LIGHTS: [number, number][] = [[164, -90], [214, -90], [214, -41], [164, -41]];
type Phase = 'green' | 'amber' | 'red';

export class TrafficLightJam implements System {
  static anchor = { x: SX, z: SZ, r: 90 };
  private group = new THREE.Group();
  private lamps!: InstBatch;
  private ring!: InstHandle;
  private beam!: InstHandle;
  private flash!: InstHandle;
  private cams: InstHandle[] = [];
  private blip: Blip = { x: SX, z: SZ, color: '#ff3b30', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private active = false;
  private idx = 0;
  private left = 0;
  private camT = CAM_EVERY;
  private flashT = 0;
  private reds = 0;
  private wins = 0;
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).trafficLightJam = this;
    this.group.name = 'traffic-light-jam';
    this.group.userData.hero = true;
    game.gfx.scene.add(this.group);
    this.loadWins();
    this.buildKit();
    this.lamps = inst.batch('orb', LIGHTS.length * 3, { owner: this.group, base: new THREE.Matrix4().makeScale(0.34, 0.34, 0.34) });
    for (let j = 0; j < LIGHTS.length; j++) {
      const [px, pz] = this.postPos(j);
      for (let k = 0; k < 3; k++) this.lamps.setMatrixAt(j * 3 + k, this._m.makeTranslation(px, 4.1 - k * 0.8, pz));
      this.cams.push(inst.add('box', { x: px, y: 5.1, z: pz, sx: 0.9, sy: 0.45, sz: 0.5, color: 0xffd23f, owner: this.group }));
    }
    this.ring = inst.add('ring', { x: SX, y: 0.08, z: SZ, scale: 3, color: 0xff3b30, owner: this.group });
    this.beam = inst.add('beam', { x: SX, y: 0, z: SZ, scale: 1.5, color: 0xff3b30, owner: this.group });
    this.beam.setVisible(false);
    this.flash = inst.add('orb', { x: SX, y: 5, z: SZ, scale: 1.6, color: 0xffffff, owner: this.group });
    this.flash.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-jam'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'traffic-jam', name: 'TRAFFIC JAM', glyph: 'J', bg: '#8a1f1f',
        rows: () => [
          { t: 'Traffic Light Jam', s: this.active ? `Light ${this.idx + 1}/4 - ${Math.ceil(this.left)}s left - camera in ${Math.ceil(this.camT)}s` : this.open() ? `4 red lights, ${PAY.petty} dollars each, finish ${PAY.big} dollars` : `Closed - ${OPEN_H}:00-${CLOSE_H}:00`, c: '#ffb3a8' },
          { t: 'Start the jam', s: this.active ? 'Jam live' : `In your vehicle at ${SX}, ${SZ}`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  /** Staggered cycle so each light is red on its own beat. */
  private phaseOf(j: number): Phase {
    const t = (((this.game.time + j * (CYCLE / 4)) % CYCLE) + CYCLE) % CYCLE;
    if (t < GREEN_T) return 'green';
    if (t < GREEN_T + AMBER_T) return 'amber';
    return 'red';
  }

  /** Post stands on a sidewalk: >= 11.5 m from every road line (multiples of
   *  82, 18 m wide). The LIGHTS points stay as flat crossing targets on the
   *  road; only the solid posts, housings and bollards live off it. */
  private postPos(j: number): [number, number] {
    switch (j) {
      case 0: return [CX + 11.5, -82 - 11.5]; // east of x=164, south of z=-82
      case 1: return [220, -82 - 11.5];       // south of z=-82 (x=220 is a block)
      case 2: return [220, -35];              // block interior, as before
      default: return [CX + 11.5, CZ];        // east of x=164
    }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const paint = (g: THREE.BufferGeometry, hex: number) => {
      const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      return g;
    };
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) => {
      parts.push(paint(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), hex));
    };
    const cyl = (x: number, y: number, z: number, r: number, h: number, hex: number, seg = 8) => {
      parts.push(paint(new THREE.CylinderGeometry(r, r * 1.15, h, seg).translate(x, y, z), hex));
    };
    // Merged signal gantries: post, cross-arm, lamp housing and visor per light.
    for (let j = 0; j < LIGHTS.length; j++) {
      const [px, pz] = this.postPos(j);
      cyl(px, 2.6, pz, 0.16, 5.2, 0x2b343d, 6);
      // No cross-arm reaching back over the road: the housing sits on the post.
      box(px, 3.7, pz, 0.8, 3.0, 0.55, 0x141a20);
      box(px, 5.45, pz, 1.0, 0.18, 0.7, 0xffd23f);
      box(px, 4.95, pz, 1.0, 0.5, 0.7, 0x222a33);
      // Bollards ring the sidewalk post (+-2 m stays >= 9.5 m from any road).
      for (const [cx, cz] of [[px - 2, pz - 2], [px + 2, pz - 2], [px - 2, pz + 2], [px + 2, pz + 2]] as const) {
        cyl(cx, 0.45, cz, 0.3, 0.9, 0xff7a1a, 8);
      }
    }
    // Start arch on the east sidewalk (legs at SX-4 / SX+4, beam 8.4 m wide).
    for (const dx of [-4, 4]) cyl(SX + dx, 2.6, SZ + 5, 0.16, 5.2, 0x2b343d, 6);
    box(SX, 5.3, SZ + 5, 8.4, 0.9, 0.18, 0x8a1f1f);
    box(SX, 5.3, SZ + 5, 8.4, 0.22, 0.2, 0xffd23f);
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.15 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('TRAFFIC LIGHT JAM', `Closed - ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!this.game.player.vehicle) { this.game.hud.toast('TRAFFIC LIGHT JAM', 'Get in a vehicle first - this is a driving jam'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - SX, p.z - SZ) > 14) { this.game.hud.toast('TRAFFIC LIGHT JAM', 'Drive to the start arch first'); return; }
    const lights = this.game.feature<{ debug?: () => unknown }>('TrafficLights');
    void lights; // a real TrafficLights system, when one appears, owns the city cycle; this jam keeps its own
    this.active = true; this.idx = 0; this.left = ROUND_T; this.camT = CAM_EVERY; this.flashT = 0; this.reds = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'traffic-light-jam', text: 'Run 4 red lights over 10 m/s in 4 minutes - duck every camera flash' });
    this.game.hud.toast('TRAFFIC LIGHT JAM', `4 reds - ${PAY.petty} dollars each, double over 15 m/s - finish ${PAY.big} dollars - cameras flash every ${CAM_EVERY}s`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
  }

  private cross() {
    const j = LIGHTS[this.idx];
    if (!j) return;
    const phase = this.phaseOf(this.idx);
    const speed = Math.abs(this.game.player.vehicle?.speed ?? 0);
    if (phase === 'red') {
      if (speed > MIN_RED) {
        const fast = speed > FAST_RED;
        const pay = fast ? PAY.petty * 2 : PAY.petty;
        this.reds++;
        this.game.bus.emit('cash', { amount: pay, reason: fast ? 'fast red light run' : 'red light run' });
        this.game.hud.toast(`RED LIGHT - ${this.idx + 1}/4`, `+${pay} dollars at ${Math.round(speed)} m/s${fast ? ' - double pay!' : ''}`);
        this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
      } else {
        this.game.hud.toast(`TOO SLOW - ${this.idx + 1}/4`, `Red light, but only ${Math.round(speed)} m/s - over ${MIN_RED} m/s pays`);
        this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
      }
    } else {
      const pay = Math.floor(PAY.petty / 2);
      this.game.bus.emit('cash', { amount: pay, reason: phase === 'amber' ? 'amber light, half pay' : 'green light, half pay' });
      this.game.hud.toast(`${phase.toUpperCase()} LIGHT - ${this.idx + 1}/4`, `+${pay} dollars - half pay, red pays full`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
    }
    this.idx++;
    if (this.idx >= LIGHTS.length) this.finish();
  }

  private finish() {
    this.active = false;
    this.wins++;
    this.saveWins();
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'traffic light jam complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'traffic-light-jam', text: `All 4 lights - ${this.reds} on red - +${PAY.big} dollars` });
    this.game.hud.toast('JAM BANKED!', `All 4 lights, ${this.reds} on red - +${PAY.big} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.7);
    this.setHud('');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'traffic-light-jam', text: why });
      this.game.hud.toast('JAM OVER', why);
    }
    this.setHud('');
  }

  /** Camera flash at the current light: red = caught, green/amber = ducked. */
  private cameraFlash() {
    const j = LIGHTS[this.idx];
    if (!j) return;
    const [px, pz] = this.postPos(this.idx);
    this.flash.set(px, 5.1, pz, 2.2);
    this.flash.setVisible(true);
    this.flashT = 0.45;
    this.cams[this.idx]?.setColor(0xff3b30);
    if (this.phaseOf(this.idx) === 'red') {
      this.left -= CAM_COST;
      try { this.game.wanted?.addHeat(CAM_HEAT); } catch { /* wanted may be streamed out */ }
      this.game.hud.toast('CAMERA FLASH!', `Caught on red - -${CAM_COST}s and +${CAM_HEAT} heat - duck the next flash`);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.7);
    } else {
      this.game.hud.toast('CAMERA FLASH - DUCKED', 'Flash landed on green - no ticket this time');
      this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.4);
    }
    setTimeout(() => { if (!this.disposed) this.cams[this.idx]?.setColor(0xffd23f); }, 1200);
  }

  private syncLamps() {
    for (let j = 0; j < LIGHTS.length; j++) {
      const lit = this.phaseOf(j) === 'green' ? 2 : this.phaseOf(j) === 'amber' ? 1 : 0;
      for (let k = 0; k < 3; k++) {
        const on = k === lit;
        this.lamps.setColorAt(j * 3 + k, this._c.setHex(k === 0 ? (on ? 0xff3b30 : 0x5a1a16) : k === 1 ? (on ? 0xffb020 : 0x5a4316) : (on ? 0x2ee86b : 0x164a2a)));
      }
    }
    this.lamps.visible = true;
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* optional */ }
  }

  private loadWins() {
    try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-traffic-light-jam') ?? '{}').wins) || 0; } catch { this.wins = 0; }
  }
  private saveWins() {
    try { localStorage.setItem('havocbay-traffic-light-jam', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - SX, cam.z - SZ) < NEAR;
    this.visible = near;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.syncLamps();
    const p = this.game.player.position;
    const inVehicle = !!this.game.player.vehicle;

    if (!this.active) {
      this.beam.setVisible(false);
      this.ring.set(SX, 0.08, SZ, 3.4 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(this.open() ? 0xff3b30 : 0x5a6a72);
      this.ring.setVisible(true);
      this.blip.x = SX; this.blip.z = SZ; this.blip.color = this.open() ? '#ff3b30' : '#5a6a72'; this.blip.size = 8;
      if (Math.hypot(p.x - SX, p.z - SZ) < 40) this.game.frameBlips.push(this.blip);
      if (!this.game.dead && inVehicle && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 196) {
        (this.game as any).interact?.offer({
          id: 'traffic-jam-start', x: SX, y: 1, z: SZ, r: 14, priority: 4, vehicleOk: true,
          label: this.open() ? `Start Traffic Light Jam - 4 reds, finish pays ${PAY.big} dollars` : `Traffic Light Jam (closed - ${OPEN_H}:00-${CLOSE_H}:00)`,
          act: () => this.start(),
        });
      }
      this.setHud(this.open()
        ? `TRAFFIC LIGHT JAM - red over ${MIN_RED} m/s pays ${PAY.petty} dollars, over ${FAST_RED} m/s double, green pays half - finish ${PAY.big} dollars${this.wins ? ` - jams banked ${this.wins}` : ''}`
        : `TRAFFIC LIGHT JAM - closed (open ${OPEN_H}:00-${CLOSE_H}:00) - hour ${Math.floor(this.game.gfx.timeOfDay)}:00`);
      return;
    }

    this.left -= dt;
    if (this.flashT > 0) { this.flashT -= dt; if (this.flashT <= 0) this.flash.setVisible(false); }
    this.camT -= dt;
    if (this.camT <= 0) { this.camT = CAM_EVERY; this.cameraFlash(); if (this.left <= 0) { this.end(false, 'Caught on camera with no time left'); return; } }
    if (this.left <= 0) { this.end(false, `Out of time on light ${this.idx + 1} of 4`); return; }
    if (!inVehicle) { this.end(false, 'You left your vehicle mid-jam'); return; }
    const j = LIGHTS[this.idx];
    if (!j) { this.finish(); return; }
    const ph = this.phaseOf(this.idx);
    const pulse = 3 + Math.sin(this.game.time * 4) * 0.35;
    this.ring.set(j[0], 0.08, j[1], pulse);
    this.ring.setColor(ph === 'green' ? 0x2ee86b : ph === 'amber' ? 0xffb020 : 0xff3b30);
    this.ring.setVisible(true);
    this.beam.setTRS(j[0], 0, j[1], 1.5, 14, 1.5, 0);
    this.beam.setColor(ph === 'green' ? 0x2ee86b : ph === 'amber' ? 0xffb020 : 0xff3b30);
    this.beam.setVisible(true);
    this.blip.x = j[0]; this.blip.z = j[1];
    this.blip.color = ph === 'green' ? '#2ee86b' : ph === 'amber' ? '#ffb020' : '#ff3b30';
    this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    if ((p.x - j[0]) ** 2 + (p.z - j[1]) ** 2 < CROSS_R * CROSS_R) this.cross();
    if (!this.active) return;
    const speed = Math.abs(this.game.player.vehicle?.speed ?? 0);
    const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
    this.setHud(`LIGHT ${this.idx + 1}/4 - ${ph.toUpperCase()} - ${Math.round(speed)} m/s - ${Math.round(Math.hypot(p.x - j[0], p.z - j[1]))}m - ${mins}:${String(secs).padStart(2, '0')} left - camera in ${Math.max(0, Math.ceil(this.camT))}s (red = -${CAM_COST}s, +${CAM_HEAT} heat)`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.visible, idx: this.idx, reds: this.reds,
      timeLeft: Math.max(0, Math.round(this.left * 10) / 10), camIn: Math.max(0, Math.round(this.camT * 10) / 10),
      phase: this.active ? this.phaseOf(this.idx) : null, open: this.open(), wins: this.wins, x: SX, z: SZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    try { this.lamps.dispose(); this.ring.remove(); this.beam.remove(); this.flash.remove(); for (const c of this.cams) c.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).trafficLightJam;
  }
}
