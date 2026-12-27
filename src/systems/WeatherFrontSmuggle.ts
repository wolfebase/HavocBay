/**
 * S1246 - Weather Front Smuggle: ride the storm line in.
 * Boats (game.boats) has no spawn API (verified in src/systems/Boats.ts: only
 * game.boats.active / game.boating), and Weather has no .raining flag (its
 * state lives in weather.cur.rain / weather.name), so this feature uses a
 * scripted mats-built smuggler boat at a water spot found from (369, 560)
 * (falling back to (369, 560) itself) plus the real weather read with `?.`.
 * 15:00-21:00, an interact.offer (vehicleOk) starts a 4-minute smuggle:
 * run 4 blipped storm-front gates in order, hold 1.5 s at each to load a
 * crate into the hold (PAY.petty each, double under 40 s on a gate). A rain
 * squall every 25 s pushes the boat (a load finished mid-squall costs 10 s)
 * and a customs ped patrols the break (caught within 3 m costs 10 s and
 * +50 heat). Finish pays PAY.big.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { SEA_Y, waterLevelAt, bestYaw } from '../entities/Boat';
import { terrainHeight } from '../world/Layout';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const CX = 369, CZ = 560;
const REST_X = CX + 15; // rest sign/ring sit 15 m east of the buggy ring
const NEAR = 320;
const OPEN_H = 15, CLOSE_H = 21;
const TOTAL_S = 240, HOLD_S = 1.5, GATE_R = 8, FAST_S = 40;
const SQUALL_EVERY = 25, SQUALL_LEN = 5, PENALTY = 10, SPOT_R = 3;
const GATES_N = 4, GATE_STEP = 38;

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class WeatherFrontSmuggle implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private boat = new THREE.Group();
  private boatPos = new THREE.Vector3(CX, SEA_Y, CZ);
  private boatYaw = 0;
  private gates: { x: number; z: number }[] = [];
  private crates: THREE.Mesh[] = [];
  private crateGeo = new THREE.BoxGeometry(1.6, 1.1, 1.2);
  private ring!: InstHandle;
  private beam!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#7fd4ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = 0;
  private idx = 0;
  private gateAge = 0;
  private runT = 0;
  private squallLeft = 0;
  private squallAcc = 0;
  private pollT = 0;
  private catchCd = 0;
  private smuggles = 0;
  private ped: CharacterModel | null = null;
  private pedWp = 0;
  private pedT = 0;
  private home = new THREE.Vector3(CX, SEA_Y, CZ);

  constructor(private game: Game) {
    (game as any).weatherFrontSmuggle = this;
    this.group.name = 'weather-front-smuggle';
    this.boat.name = 'weather-front-smuggle-boat';
    this.group.add(this.boat);
    game.gfx.scene.add(this.group);
    this.home = this.waterSpot(CX, CZ);
    this.boatPos.copy(this.home);
    this.boatYaw = bestYaw(this.home.x, this.home.z);
    this.buildBoat();
    this.boat.visible = false; // boat + crates + beams are run-only
    props.add(this.group, 'sign', { x: REST_X, y: 0, z: CZ, rotY: Math.PI, text: 'SMUGGLER', color: 0x155e75 });
    for (let i = 0; i < GATES_N; i++) {
      const m = new THREE.Mesh(this.crateGeo, mats.std({ color: 0x8a6a40, roughness: 0.85 }));
      m.castShadow = false; m.visible = false; m.userData.noBatch = true;
      this.boat.add(m);
      m.position.set(-1.2 + i * 0.8, 2.25, -1 + (i % 2) * 1.6);
      this.crates.push(m);
    }
    this.ring = inst.add('ring', { x: REST_X, y: 0.05, z: CZ, scale: 2.5, color: 0x7fd4ff, owner: this.group });
    this.beam = inst.add('beam', { x: this.home.x, y: SEA_Y, z: this.home.z, sx: 1.2, sy: 22, sz: 1.2, color: 0x7fd4ff, owner: this.group, visible: false }); // run only
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down on the storm line'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'weather-front-smuggle', name: 'STORM SMUGGLE', glyph: 'S', bg: '#155e75',
        rows: () => [
          { t: 'Weather Front Smuggle', s: this.active ? `Crate ${this.idx + 1}/4 - ${Math.ceil(this.left)}s left` : `15:00-21:00 at the storm-line boat - 4 crates, finish pays ${PAY.big} dollars`, c: '#7fd4ff' },
          { t: 'Start a smuggle', s: this.active ? 'Smuggle live' : 'Ride the storm line in', act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, idx: this.idx, timeLeft: Math.max(0, Math.ceil(this.left)), squall: this.squallLeft > 0, raining: this.raining(), open: this.open(), smuggles: this.smuggles, x: this.boatPos.x, z: this.boatPos.z };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private raining(): boolean {
    const w = (this.game as any).weather;
    if (!w) return false;
    return w.raining === true || w.name === 'rain' || w.name === 'storm' || (typeof w.cur?.rain === 'number' && w.cur.rain > 0.3);
  }

  private waterSpot(x: number, z0: number): THREE.Vector3 {
    const c = this.game.city;
    try {
      for (let z = z0; z < z0 + 500; z += 3)
        if (c.isWater(x, z) && SEA_Y - terrainHeight(x, z) >= 1.6) return new THREE.Vector3(x, SEA_Y, z);
    } catch { /* fall back */ }
    return new THREE.Vector3(x, SEA_Y, z0);
  }

  /** Four gates south of the boat, each shifted sideways until it sits on water. */
  private makeGates() {
    this.gates.length = 0;
    for (let i = 0; i < GATES_N; i++) {
      const z = this.home.z + GATE_STEP * (i + 1);
      let gx = this.home.x;
      for (const dx of [0, -12, 12, -24, 24, -36, 36, -48, 48]) {
        try { if (this.game.city.isWater(this.home.x + dx, z) && SEA_Y - terrainHeight(this.home.x + dx, z) >= 1.2) { gx = this.home.x + dx; break; } } catch { gx = this.home.x + dx; break; }
      }
      this.gates.push({ x: gx, z });
    }
  }

  private buildBoat() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => {
      const g = coloured(geo.toNonIndexed(), color); g.translate(x, y, z); parts.push(g);
    };
    // Hull: white stern block + rounded (spherical) bow, rust-brown gunwale rail.
    put(new THREE.BoxGeometry(3.2, 1.5, 6.6), 0xf2ece0, 0, 0.5, -1.2);
    { const bow = new THREE.SphereGeometry(1.6, 12, 10); bow.scale(1, 0.62, 1.35); put(bow, 0xf2ece0, 0, 0.45, 2.6); }
    put(new THREE.BoxGeometry(3.4, 0.35, 6.9), 0x8a4a2a, 0, 1.45, -1.2); // gunwale (stern)
    { const rail = new THREE.SphereGeometry(1.7, 12, 8); rail.scale(1, 0.18, 1.35); put(rail, 0x8a4a2a, 0, 1.5, 2.6); }
    put(new THREE.BoxGeometry(3.3, 0.18, 0.3), 0x24384e, 0, 0.55, 4.15); // navy bow waterline
    put(new THREE.BoxGeometry(2.6, 0.25, 5.6), 0x9a7b58, 0, 1.75, -0.6); // deck / hold
    // White wheelhouse, warm window, roof.
    put(new THREE.BoxGeometry(2.2, 1.9, 3.0), 0xf2ece0, 0, 2.85, 1.6);
    put(new THREE.BoxGeometry(2.45, 0.22, 3.3), 0x24384e, 0, 3.9, 1.6);
    put(new THREE.BoxGeometry(2.24, 0.3, 0.1), 0xffd9a0, 0, 3.1, 3.12); // warm window stripe (front)
    put(new THREE.BoxGeometry(0.1, 0.8, 2.4), 0xffd9a0, -1.12, 3.1, 1.6);
    put(new THREE.BoxGeometry(0.1, 0.8, 2.4), 0xffd9a0, 1.12, 3.1, 1.6);
    // Mast, boom, lamp, motor, stern net + floats.
    put(new THREE.CylinderGeometry(0.1, 0.12, 5.6, 6), 0x3b2a1c, -0.8, 4.8, 1.0);
    put(new THREE.CylinderGeometry(0.05, 0.05, 4.2, 6), 0x3b2a1c, -0.8, 6.2, -1.2);
    put(new THREE.SphereGeometry(0.16, 10, 8), 0xffe9b8, -0.8, 7.65, 1.0); // mast lamp
    put(new THREE.CylinderGeometry(0.28, 0.42, 1.1, 8), 0x6b4a2e, 0.9, 2.35, -4.0);
    put(new THREE.BoxGeometry(2.4, 0.06, 1.4), 0x4a4f57, 0, 2.15, -4.3); // net over stern
    for (let i = 0; i < 5; i++) put(new THREE.SphereGeometry(0.18, 8, 6), i % 2 ? 0xd9705a : 0xf2ece0, -1.0 + i * 0.5, 2.35, -4.7 - (i % 2) * 0.35);
    put(new THREE.BoxGeometry(0.2, 0.9, 0.2), 0x6b4a2e, -1.3, 2.6, -4.3);
    put(new THREE.BoxGeometry(0.2, 0.9, 0.2), 0x6b4a2e, 1.3, 2.6, -4.3);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.2 }));
    mesh.name = 'smuggler-kit'; mesh.castShadow = false; mesh.receiveShadow = true;
    this.boat.add(mesh);
    // Warm window glow as one separate emissive pane (merged mesh stays vertex-coloured).
    const pane = new THREE.Mesh(new THREE.BoxGeometry(2.26, 0.34, 0.06), mats.std({ color: 0xffd9a0, emissive: 0xffb84d, emissiveIntensity: 1.6, roughness: 0.4 }));
    pane.position.set(0, 3.1, 3.16); pane.castShadow = false; this.boat.add(pane);
  }

  /** Player position, or the real boat's position when riding one. */
  private effPos(out: THREE.Vector3): THREE.Vector3 {
    const b = (this.game as any).boating ?? (this.game as any).boats?.active;
    if (b && typeof b.position?.x === 'number' && !this.game.player.vehicle) out.set(b.position.x, b.position.y, b.position.z);
    else out.copy(this.game.player.position);
    return out;
  }

  private start() {
    if (this.active || this.disposed || this.game.dead || !this.open()) return;
    if (this.effPos(_v).distanceTo(this.boatPos) > 30) { this.game.hud.toast('STORM SMUGGLE', 'Get to the smuggler boat first'); return; }
    this.active = true; this.left = TOTAL_S; this.idx = 0; this.gateAge = 0; this.runT = 0;
    this.squallLeft = 0; this.squallAcc = 0; this.pollT = 0; this.catchCd = 0;
    this.boatPos.copy(this.home); this.makeGates();
    for (const c of this.crates) c.visible = false;
    this.spawnPed();
    this.game.bus.emit('mission', { kind: 'start', id: 'weather-front-smuggle', text: 'Run 4 storm-front gates and load the hold' });
    this.game.bus.emit('crime', { kind: 'weather-front-smuggle', heat: 20, position: this.game.player.position.clone() });
    this.game.hud.toast('STORM SMUGGLE', `Ride the storm line - 4 crates, finish pays ${PAY.big} dollars${this.raining() ? ' - rain is up' : ''}`);
    this.markGate();
  }

  private markGate() {
    if (this.idx >= this.gates.length) { this.ring.setVisible(false); this.beam.setVisible(false); return; }
    const g = this.gates[this.idx];
    this.ring.set(g.x, waterLevelAt(g.x, g.z) + 0.2, g.z, 5.5);
    this.beam.setTRS(g.x, waterLevelAt(g.x, g.z), g.z, 1.2, 22, 1.2);
    this.ring.setVisible(true); this.beam.setVisible(true);
    this.blip.x = g.x; this.blip.z = g.z;
  }

  private spawnPed() {
    if (this.ped || this.gates.length === 0) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('police', false, () => 0.37));
      m.object.position.set(this.gates[0].x + 8, 0, this.gates[0].z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.ped = m; this.pedWp = 1; this.pedT = 0;
    } catch { this.ped = null; }
  }

  private removePed() {
    if (!this.ped) return;
    try { this.ped.object.removeFromParent(); } catch { /* gone */ }
    this.ped = null;
  }

  /** Load the current gate's crate into the hold. */
  private load() {
    if (!this.active || this.idx >= this.gates.length) return;
    const fast = this.gateAge < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    const midSquall = this.squallLeft > 0;
    const crate = this.crates[this.idx];
    if (crate) crate.visible = true;
    this.game.bus.emit('cash', { amount: pay, reason: 'storm-front crate' });
    this.game.bus.emit('crime', { kind: 'weather-front-smuggle', heat: 10, position: this.game.player.position.clone() });
    if (midSquall) {
      this.left = Math.max(0, this.left - PENALTY);
      this.game.hud.toast(`CRATE ${this.idx + 1}/4 LOADED MID-SQUALL`, `+${pay} dollars${fast ? ' (under 40 s - double)' : ''} - -${PENALTY} s`);
    } else {
      this.game.hud.toast(`CRATE ${this.idx + 1}/4 LOADED`, `+${pay} dollars${fast ? ' (under 40 s - double)' : ''} - hold filled`);
    }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.idx++; this.gateAge = 0;
    if (this.idx >= this.gates.length) this.end(true, 'All 4 crates in the hold - storm line ridden');
    else this.markGate();
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.removePed();
    this.ring.set(REST_X, 0.05, CZ, 2.5); this.ring.setVisible(true); this.beam.setVisible(false);
    for (const c of this.crates) c.visible = false;
    if (won) {
      this.smuggles++;
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'weather front smuggle' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'weather-front-smuggle', text: why });
      this.game.hud.toast('SMUGGLE BANKED!', `${why} - +${PAY.big} dollars`);
      try { this.game.wanted?.addHeat(-30); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'weather-front-smuggle', text: why });
      this.game.hud.toast('SMUGGLE OVER', why);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  /** 1 Hz: squall cadence, customs catch check. */
  private poll() {
    this.squallAcc += 1;
    if (this.squallAcc >= SQUALL_EVERY) {
      this.squallAcc = 0; this.squallLeft = SQUALL_LEN;
      this.game.hud.toast('RAIN SQUALL!', 'The front is pushing the boat - loads mid-squall cost 10 s');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
    } else if (this.squallLeft > 0) this.squallLeft--;
    if (this.catchCd > 0) this.catchCd--;
    if (this.ped && this.catchCd <= 0 && this.effPos(_v).distanceTo(_p.set(this.ped.object.position.x, 0, this.ped.object.position.z)) < SPOT_R + 0.6) {
      this.catchCd = 4;
      this.left = Math.max(0, this.left - PENALTY);
      try { this.game.wanted?.addHeat(50); } catch { /* optional */ }
      this.game.hud.toast('CUSTOMS CAUGHT YOU', `-${PENALTY} s and heat rising`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  private updatePed(dt: number) {
    const m = this.ped; if (!m || this.gates.length === 0) return;
    this.pedT += dt;
    const wp = this.gates[this.pedWp % this.gates.length];
    const tx = wp.x + 8, tz = wp.z + (this.pedWp % 2 ? 6 : -6);
    const o = m.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const d = Math.hypot(dx, dz);
    if (d < 1.5) { this.pedWp++; return; }
    o.position.x += (dx / d) * 1.8 * dt;
    o.position.z += (dz / d) * 1.8 * dt;
    o.position.y = Math.max(0, waterLevelAt(o.position.x, o.position.z) + 0.2);
    o.rotation.y = Math.atan2(dx, dz);
    if (this.pedT > 0.4) { this.pedT = 0; try { m.play('walk', 0); } catch { /* clip loading */ } }
    m.update(dt);
  }

  update(dt: number) {
    if (this.disposed) return;
    const g = this.game, cam = g.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = near || this.active;
    this.boat.visible = this.active;
    if (!this.active && !near) { this.setHud(''); this.ring.setVisible(false); this.beam.setVisible(false); return; }
    if (!this.active) { this.ring.set(REST_X, 0.05, CZ, 2.5); this.ring.setVisible(true); this.beam.setVisible(false); }
    if (!this.active && !this.open()) {
      this.setHud(`WEATHER FRONT SMUGGLE ${OPEN_H}:00-${CLOSE_H}:00 - ride the storm line, 4 crates, finish pays ${PAY.big} dollars`);
      return;
    }

    // Boat: idle bob, or slowly working toward the current gate while active.
    const bob = Math.sin(g.time * 0.9) * 0.12;
    if (this.active && this.idx < this.gates.length) {
      const gt = this.gates[this.idx];
      const dx = gt.x - this.boatPos.x, dz = gt.z - this.boatPos.z;
      const d = Math.hypot(dx, dz);
      if (d > 4) {
        this.boatPos.x += (dx / d) * 2.4 * dt;
        this.boatPos.z += (dz / d) * 2.4 * dt;
        this.boatYaw = Math.atan2(dx, dz);
      }
      if (this.squallLeft > 0) {
        const w = (g as any).weather?.wind;
        const wx = w && typeof w.x === 'number' ? w.x : 6, wz = w && typeof w.z === 'number' ? w.z : 3;
        const wl = Math.hypot(wx, wz) || 1;
        this.boatPos.x += (wx / wl) * 3.2 * dt;
        this.boatPos.z += (wz / wl) * 3.2 * dt;
      }
    }
    this.boatPos.y = waterLevelAt(this.boatPos.x, this.boatPos.z) + bob;
    this.boat.position.set(this.boatPos.x, this.boatPos.y, this.boatPos.z);
    this.boat.rotation.set(Math.sin(g.time * 0.8) * 0.012, this.boatYaw, Math.sin(g.time * 0.6 + 1) * 0.01);

    if (!this.active) {
      this.blip.x = this.boatPos.x; this.blip.z = this.boatPos.z;
      this.blip.color = this.open() ? '#7fd4ff' : '#8a8f96'; this.blip.size = 10;
      g.frameBlips.push(this.blip);
      this.setHud(`WEATHER FRONT SMUGGLE - 4 storm-front crates, each ${PAY.petty} dollars (double under 40 s), finish ${PAY.big} dollars${this.raining() ? ' - RAIN UP' : ''}${this.smuggles ? ` - smuggles ${this.smuggles}` : ''}`);
      const dBoat = this.effPos(_v).distanceTo(this.boatPos);
      if (this.open() && !g.dead && dBoat < 14) {
        (g as any).interact?.offer({
          id: 'weather-front-smuggle-start', x: this.boatPos.x, y: 1.2, z: this.boatPos.z, r: 14, priority: 6, vehicleOk: true,
          label: `Smuggle the storm line - 4 crates, finish pays ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }

    this.left -= dt; this.gateAge += dt; this.runT += dt;
    if (this.left <= 0) { this.end(false, 'The front moved on - out of time'); return; }
    if (g.dead) { this.end(false, 'You went down on the storm line'); return; }
    this.pollT += dt;
    if (this.pollT >= 1) { this.pollT = 0; this.poll(); }
    if (this.left <= 0) { this.end(false, 'The front moved on - out of time'); return; }

    const gt = this.gates[this.idx];
    this.blip.x = gt.x; this.blip.z = gt.z;
    this.blip.color = this.squallLeft > 0 ? '#ff8a3a' : '#7fd4ff'; this.blip.size = 11;
    g.frameBlips.push(this.blip);
    if (this.effPos(_v).distanceTo(_p.set(gt.x, 0, gt.z)) < GATE_R) {
      (g as any).interact?.offer({
        id: 'weather-front-smuggle-load', x: gt.x, y: 1.2, z: gt.z, r: GATE_R, priority: 9, hold: HOLD_S, vehicleOk: true,
        label: `Hold to load crate ${this.idx + 1}/4 - ${this.gateAge < FAST_S ? PAY.petty * 2 : PAY.petty} dollars${this.squallLeft > 0 ? ' (SQUALL: -10 s)' : ''}`,
        act: () => this.load(),
      });
    }
    this.updatePed(dt);
    const secs = Math.ceil(this.left);
    this.setHud(`STORM SMUGGLE ${this.idx + 1}/4 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - gate ${this.gateAge < FAST_S ? '(under 40 s: double pay)' : '(slow: single pay)'}${this.squallLeft > 0 ? ` - SQUALL ${this.squallLeft}s` : ''}${this.ped ? ' - customs patrolling' : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removePed();
    this.game.gfx.scene.remove(this.group);
    const seen = new Set<THREE.BufferGeometry>();
    this.boat.traverse((o) => { // boat only: the rest SMUGGLER sign is a shared PropKit prop
      const m = o as THREE.Mesh;
      if (m.isMesh && !seen.has(m.geometry)) { seen.add(m.geometry); m.geometry.dispose(); }
    });
    this.crateGeo.dispose();
    this.ring.remove(); this.beam.remove();
    this.hud?.remove();
    delete (this.game as any).weatherFrontSmuggle;
  }
}

const _v = new THREE.Vector3(), _p = new THREE.Vector3();
