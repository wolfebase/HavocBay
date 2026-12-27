// clearing: 60
/**
 * S2507 Geyser Catapult - pump the pressure, launch on the burst.
 * A vent charges on its own cycle: rumbling, then a short burst window,
 * then quiet. Hold E at the vent to pump pressure, steer with A/D, and
 * release to launch the crate. A launch inside the burst rides the
 * eruption (extra power); a burst that ends with pressure still in the
 * vent boils over and dumps it. A crate landing in a ring banks
 * PAY.petty; 4 ring landings pay PAY.job, and 4 with no boil-over also
 * pay PAY.score. Launching on an empty vent costs PAY.petty.
 * Entry PAY.petty, 4 minutes, open 10:00-18:00. Perf: 1 vent, 4 inst
 * rings, 1 crate, skip when camera > 300 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHint, keyHintCap } from '../ui/KeyHint';

const CX = 1442, CZ = 518;
const NEAR = 300;
const DURATION = 240;
const OPEN_H = 10, CLOSE_H = 18;
const GRAV = 14;
const VENT_R = 4.2; // metres from the vent to pump
const PUMP_RATE = 0.55; // pressure per second held
const LEAK_RATE = 0.045;
const EMPTY_P = 0.25;
const CYCLE = 9; // seconds: charge, burst, quiet
const BURST_AT = 6.2; // cycle time the burst starts
const BURST_LEN = 2.3;
const RING_R = 2.2;
const RING_COLOR = 0xffd23f, RING_HIT = 0x3cdc5a, RING_FLASH_T = 1.2;

const STALL: readonly [number, number] = [CX - 7, CZ + 6];
// Ring fan north of the vent: angle (rad from -z) and distance (m).
const RINGS: readonly (readonly [number, number])[] = [
  [-0.42, 19], [-0.14, 25], [0.15, 31], [0.43, 37],
];
const VENT: readonly [number, number] = [CX, CZ];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _pos = new THREE.Vector3();
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _s1 = new THREE.Vector3(1, 1, 1);

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  const g = flat(geo);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return tint(g, hex);
}

export class GeyserCatapult implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private rings!: InstBatch;
  private ventRing!: InstHandle;
  private aimRing!: InstHandle;
  private steam: THREE.Mesh;
  private steamMat = mats.uniqueBasic({ color: 0xcfeeff, transparent: true, opacity: 0, depthWrite: false });
  private crate: THREE.Mesh;
  private crateGeo = new THREE.BoxGeometry(1.1, 1.1, 1.1);
  private ventGeo: THREE.BufferGeometry | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private disposed = false;
  private baseY = 12.4;
  private keeper: CharacterModel | null = null;

  private running = false;
  private timeLeft = DURATION;
  private pressure = 0;
  private aim = 0; // rad from -z, steered with A/D
  private pumping = false;
  private cycleT = 0; // time inside the vent cycle
  private burstLaunched = false; // a launch already rode this burst
  private hits = 0;
  private launches = 0;
  private boilOvers = 0;
  private flying = false;
  private fx = 0; private fy = 0; private fz = 0;
  private fvx = 0; private fvy = 0; private fvz = 0;
  private spin = 3;
  private flashUntil: number[] = [0, 0, 0, 0];
  private lastBurstSound = -1;
  private crateAtVent = true;

  constructor(private game: Game) {
    (game as any).geyserCatapult = this;
    this.group.name = 'geyser-catapult';
    try { const y = game.city?.heightAt(CX, CZ); if (typeof y === 'number' && Number.isFinite(y)) this.baseY = y; } catch { /* fallback */ }
    game.gfx.scene.add(this.group);
    this.steam = new THREE.Mesh(new THREE.CylinderGeometry(1.3, 2.2, 1, 12, 1, true), this.steamMat);
    this.steam.position.set(CX, this.baseY + 1, CZ);
    this.steam.castShadow = false;
    this.steam.visible = false;
    this.group.add(this.steam);
    this.crate = new THREE.Mesh(this.crateGeo, mats.look('wood'));
    this.crate.castShadow = false;
    this.group.add(this.crate);
    this.build();
    this.rings = inst.batch('ring', RINGS.length, {
      owner: this.group, base: new THREE.Matrix4().makeScale(RING_R, 1, RING_R), color: RING_COLOR,
    });
    for (let i = 0; i < RINGS.length; i++) {
      const [a, dist] = RINGS[i];
      const x = VENT[0] + Math.sin(a) * dist, z = VENT[1] - Math.cos(a) * dist;
      _m.makeTranslation(x, this.yAt(x, z) + 0.15, z);
      this.rings.setMatrixAt(i, _m);
    }
    this.ventRing = inst.add('ring', { x: CX, y: this.baseY + 0.15, z: CZ, scale: 2.6, color: 0x9feaff, owner: this.group });
    this.aimRing = inst.add('ring', { x: CX, y: this.baseY + 0.15, z: CZ - 10, scale: 1.4, color: 0x7ee06a, owner: this.group, visible: false });
    this.placeCrateAtVent();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'geyser', name: 'GEYSER', glyph: 'G', bg: '#0e7c86',
      rows: () => [
        { t: 'Geyser Catapult', s: this.running ? `Hits ${this.hits}/4 - ${Math.ceil(this.timeLeft)}s left` : `Open ${OPEN_H}:00-${CLOSE_H}:00 - entry ${PAY.petty} dollars`, c: '#ffd23f' },
        { t: 'Start a run', s: this.running ? 'Run live' : `4 ring landings pay ${PAY.job} dollars`, act: () => this.start() },
      ],
    });
  }

  private yAt(x: number, z: number): number {
    try { const y = this.game.city?.heightAt(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return this.baseY;
  }

  private build() {
    // Vent: rock ring, concrete collar, steel pipe, gauge post - one merged mesh.
    const parts: THREE.BufferGeometry[] = [];
    const y = this.baseY;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      parts.push(part(new THREE.DodecahedronGeometry(1.1, 0), 0x8a7a66, CX + Math.sin(a) * 2.6, y + 0.45, CZ + Math.cos(a) * 2.6, a));
    }
    parts.push(part(new THREE.CylinderGeometry(2.2, 2.7, 1.1, 14), 0x9aa1a8, CX, y + 0.55, CZ));
    parts.push(part(new THREE.CylinderGeometry(0.8, 1.0, 1.8, 12), 0x6b7680, CX, y + 1.6, CZ));
    parts.push(part(new THREE.CylinderGeometry(1.1, 1.1, 0.35, 12), 0xd8542e, CX, y + 2.6, CZ));
    parts.push(part(new THREE.BoxGeometry(0.25, 1.6, 0.25), 0x39424a, CX + 2.2, y + 0.8, CZ + 1.4, 0.4));
    parts.push(part(new THREE.BoxGeometry(0.7, 0.7, 0.12), 0x111418, CX + 2.2, y + 1.75, CZ + 1.4, 0.4));
    parts.push(part(new THREE.BoxGeometry(4.2, 0.35, 4.2), 0x7c8288, CX, y + 0.17, CZ + 6.5, 0.1));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.ventGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'stall', { x: STALL[0], z: STALL[1], rotY: Math.PI / 4, text: 'GEYSER RIDE', color: 0x2f8f5b });
    props.add(this.group, 'lamp', { x: STALL[0] + 4, z: STALL[1] + 2, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 6, z: CZ + 4, rotY: Math.PI, color: 0x9feaff });
    props.add(this.group, 'gantry', { x: CX, z: CZ + 9, text: 'GEYSER', color: 0x2fd8ff });
    props.add(this.group, 'crates', { x: CX - 4.5, z: CZ + 2.5, rotY: -0.3, color: 0xd8a24a });
    props.add(this.group, 'bench', { x: STALL[0] - 3, z: STALL[1] - 2, rotY: 0.4, color: 0x8a5a3a });
    try {
      this.keeper = new CharacterModel(MODELS.man);
      this.keeper.applyLook(randomLook('worker', false, () => 0.47));
      this.keeper.object.position.set(STALL[0] - 1.6, this.yAt(STALL[0] - 1.6, STALL[1] - 1), STALL[1] - 1);
      this.keeper.object.rotation.y = Math.PI * 0.75;
      this.keeper.whenReady.then(() => this.keeper?.play('idle', 0)).catch(() => {});
      this.group.add(this.keeper.object);
    } catch { this.keeper = null; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private inBurst(): boolean {
    return this.cycleT >= BURST_AT && this.cycleT < BURST_AT + BURST_LEN;
  }

  private placeCrateAtVent() {
    this.fx = CX + 1.4; this.fy = this.baseY + 0.7; this.fz = CZ + 1.2;
    this.crateAtVent = true;
    this.crate.position.set(this.fx, this.fy, this.fz);
    this.crate.rotation.set(0.2, 0.5, 0);
    this.crate.visible = true;
  }

  start() {
    if (this.running) return;
    if (!this.open()) { this.game.hud.toast('GEYSER CLOSED', `Opens ${OPEN_H}:00 - ${CLOSE_H}:00`); return; }
    if (!charge(this.game, PAY.petty, 'geyser catapult entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.running = true;
    this.timeLeft = DURATION;
    this.pressure = 0; this.aim = 0; this.pumping = false;
    this.cycleT = 0; this.burstLaunched = false;
    this.hits = 0; this.launches = 0; this.boilOvers = 0;
    this.flying = false;
    this.flashUntil = [0, 0, 0, 0];
    for (let i = 0; i < RINGS.length; i++) this.rings.setColorAt(i, _c.setHex(RING_COLOR));
    this.placeCrateAtVent();
    this.game.bus.emit('mission', { kind: 'start', id: 'geyser-catapult', text: 'Pump the vent, launch on the burst, hit the rings' });
    this.game.hud.toast('GEYSER RIDE', `${keyHintCap('E', true)} at the vent - A/D aim, release on the burst`);
  }

  stop(ok: boolean) {
    if (!this.running) return;
    this.running = false;
    this.pumping = false; this.flying = false;
    this.aimRing.setVisible(false);
    this.steam.visible = false;
    this.placeCrateAtVent();
    this.setHud('');
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'geyser-catapult' });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'geyser catapult complete' });
      this.game.hud.toast('ALL 4 RINGS!', `+${PAY.job} dollars`);
      if (this.boilOvers === 0) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'geyser catapult flawless' });
        this.game.hud.toast('NO BOIL-OVER!', `+${PAY.score} dollars bonus`);
      }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'geyser-catapult' });
    }
  }

  private launch() {
    if (this.flying || !this.crateAtVent) return;
    const burst = this.inBurst();
    const empty = this.pressure < EMPTY_P;
    let power = Math.max(0.12, Math.min(1.15, this.pressure + (burst ? 0.15 : 0)));
    if (empty) power = 0.15;
    this.flying = true; this.crateAtVent = false; this.launches++;
    this.burstLaunched = burst;
    const horiz = 5 + power * 8, vy = 8 + power * 4.5;
    this.fvx = Math.sin(this.aim) * horiz;
    this.fvy = vy;
    this.fvz = -Math.cos(this.aim) * horiz;
    this.spin = 2.5 + power * 2;
    this.fx = CX; this.fy = this.baseY + 3.1; this.fz = CZ;
    this.pressure = burst ? Math.max(0, this.pressure - 0.35) : 0;
    _pos.set(CX, this.baseY + 2, CZ);
    (this.game as any).audio?.play(burst
      ? '/assets/audio/kenney-impact-sounds/impactBell_heavy_000.ogg'
      : '/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55, position: _pos });
    if (empty) {
      const lost = takeUpTo(this.game, PAY.petty, 'geyser empty vent');
      this.game.hud.toast('EMPTY VENT', lost > 0 ? `-${lost} dollars - pump first` : 'Pump first - the vent is empty');
    } else if (burst) {
      this.game.hud.toast('BURST LAUNCH!', 'Riding the eruption - extra power');
    }
  }

  private resolveLanding() {
    this.flying = false;
    let best = -1, bestD = RING_R + 0.4;
    for (let i = 0; i < RINGS.length; i++) {
      const [a, dist] = RINGS[i];
      const x = VENT[0] + Math.sin(a) * dist, z = VENT[1] - Math.cos(a) * dist;
      const d = Math.hypot(this.fx - x, this.fz - z);
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best >= 0) {
      this.hits++;
      this.flashUntil[best] = this.game.time + RING_FLASH_T;
      this.rings.setColorAt(best, _c.setHex(RING_HIT));
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'geyser crate in ring' });
      this.game.hud.toast(`RING ${this.hits}/4`, `+${PAY.petty} dollars - pump for the next burst`);
      if (this.hits >= RINGS.length) { this.stop(true); return; }
    } else {
      this.game.hud.toast('MISSED', 'Aim with A/D - pressure sets the range');
    }
    this.placeCrateAtVent();
  }

  private predictedLanding(): [number, number] {
    const burst = this.inBurst();
    const power = Math.max(0.12, Math.min(1.15, this.pressure + (burst ? 0.15 : 0)));
    const horiz = 5 + power * 8, vy = 8 + power * 4.5;
    const y0 = this.baseY + 3.1;
    const disc = Math.max(0, vy * vy + 2 * GRAV * (y0 - this.baseY - 0.35));
    const flight = (vy + Math.sqrt(disc)) / GRAV;
    return [CX + Math.sin(this.aim) * horiz * flight, CZ - Math.cos(this.aim) * horiz * flight];
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      this.group.visible = false; this.setHud(''); this.pumping = false; return;
    }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    if (this.keeper && dx * dx + dz * dz < 120 * 120) this.keeper.update(d);

    // Eruption cycle runs whether or not a run is live: the place is alive.
    const wasBurst = this.inBurst();
    this.cycleT += d;
    if (this.cycleT >= CYCLE) {
      this.cycleT -= CYCLE;
      this.burstLaunched = false;
    }
    const burst = this.inBurst();
    if (burst && !wasBurst) {
      // Burst just started: warn, then judge at the end of the burst.
      this.lastBurstSound = this.game.time;
      _pos.set(CX, this.baseY + 2, CZ);
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactGeneric_heavy_000.ogg', { volume: 0.4, position: _pos });
    }
    if (wasBurst && !burst && this.running && !this.burstLaunched && this.pressure > 0.35) {
      this.boilOvers++;
      this.pressure = 0;
      this.game.hud.toast('BOIL-OVER!', 'The burst dumped the pressure - pump again');
    }
    // Steam column + vent ring show charge and burst.
    const chargeFrac = Math.min(1, this.cycleT / BURST_AT);
    const steamH = burst ? 13 + Math.sin(this.game.time * 22) * 1.4 : chargeFrac * 2.2;
    this.steam.visible = steamH > 0.4;
    if (this.steam.visible) {
      this.steam.scale.set(1 + (burst ? 0.5 : chargeFrac * 0.3), steamH, 1 + (burst ? 0.5 : chargeFrac * 0.3));
      this.steam.position.y = this.baseY + steamH / 2 + 1;
      this.steamMat.opacity = burst ? 0.5 : 0.22 + chargeFrac * 0.18;
      this.steam.rotation.y += d * (burst ? 3 : 0.6);
    }
    const vp = this.running ? this.pressure : chargeFrac * 0.4;
    this.ventRing.set(CX, this.baseY + 0.15, CZ, 2.2 + vp * 1.1 + (burst ? 0.4 : 0));
    this.ventRing.setColor(burst ? 0xff5040 : vp > 0.8 ? 0xffc833 : 0x9feaff);
    for (let i = 0; i < RINGS.length; i++) {
      if (this.flashUntil[i] > 0 && this.game.time > this.flashUntil[i]) {
        this.flashUntil[i] = 0;
        this.rings.setColorAt(i, _c.setHex(RING_COLOR));
      }
    }

    const p = this.game.player?.position;
    if (!p || this.game.dead) { if (!this.running) this.setHud(''); return; }
    if (!this.running) {
      if (this.open() && !this.game.player.vehicle) {
        const sx = p.x - STALL[0], sz = p.z - STALL[1];
        if (sx * sx + sz * sz < 36) {
          (this.game as any).interact?.offer({
            id: 'geyser-start', x: STALL[0], y: this.yAt(STALL[0], STALL[1]) + 1, z: STALL[1], r: 6, priority: 3,
            label: `Geyser ride - ${PAY.petty} dollars entry`,
            act: () => this.start(),
          });
        }
      }
      this.setHud('');
      if (this.open()) this.game.frameBlips.push(this.blip);
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false); return; }
    this.pressure = Math.max(0, Math.min(1.15, this.pressure - LEAK_RATE * d));
    const atVent = !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < VENT_R * VENT_R;
    if (atVent && !this.flying) {
      this.aim += this.game.input.axis('KeyA', 'KeyD') * 0.9 * d;
      this.aim = Math.max(-0.55, Math.min(0.55, this.aim));
      const down = this.game.input.down('KeyE');
      if (down) {
        if (!this.pumping) { this.pumping = true; }
        this.pressure = Math.min(1.15, this.pressure + PUMP_RATE * d);
      } else if (this.pumping) {
        this.pumping = false;
        this.launch();
      }
      // Phone: hold the prompt to pump (charge polled above), release to launch.
      (this.game as any).interact?.offer({
        id: 'geyser-pump', x: CX, y: this.baseY + 1, z: CZ, r: VENT_R + 1, priority: 9, hold: 60,
        label: this.pumping
          ? `Pumping ${Math.round(this.pressure * 100)}% - release ${this.inBurst() ? 'NOW - BURST!' : 'on the burst'}`
          : `Hold to pump - ${this.inBurst() ? 'BURST! Release now' : 'wait for the burst'}`,
        act: () => { /* pressure is polled from input.down('KeyE') */ },
      });
      const [lx, lz] = this.predictedLanding();
      this.aimRing.setVisible(true);
      this.aimRing.set(lx, this.yAt(lx, lz) + 0.12, lz, 1.4);
      this.aimRing.setColor(this.inBurst() ? 0xff5040 : 0x7ee06a);
    } else {
      if (this.pumping) { this.pumping = false; this.pressure = Math.max(0, this.pressure - 0.2); }
      this.aimRing.setVisible(false);
    }
    // Crate flight.
    if (this.flying) {
      this.fvy -= GRAV * d;
      this.fx += this.fvx * d; this.fy += this.fvy * d; this.fz += this.fvz * d;
      _e.set(this.spin * this.game.time, this.spin * 0.7 * this.game.time, 0);
      _q.setFromEuler(_e);
      _m.compose(_v.set(this.fx, this.fy, this.fz), _q, _s1);
      this.crate.matrixAutoUpdate = false;
      this.crate.matrix.copy(_m);
      this.crate.matrixWorldNeedsUpdate = true;
      if (this.fy <= this.yAt(this.fx, this.fz) + 0.35) {
        this.crate.matrixAutoUpdate = true;
        this.resolveLanding();
      }
    }
    const secs = Math.max(0, Math.ceil(this.timeLeft));
    const state = this.inBurst() ? (this.burstLaunched ? 'BURST RIDDEN' : 'BURST - LAUNCH!') : this.pumping ? `PUMPING ${Math.round(this.pressure * 100)}%` : `PRESSURE ${Math.round(this.pressure * 100)}% - ${this.cycleT < BURST_AT ? `${Math.ceil(BURST_AT - this.cycleT)}s TO BURST` : 'WAIT'}`;
    this.setHud(`GEYSER ${this.hits}/4 rings  ${Math.floor(secs / 60)}:${secs % 60 < 10 ? '0' : ''}${secs % 60} left  ${state}  boils ${this.boilOvers}`);
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      hits: this.hits,
      launches: this.launches,
      boilOvers: this.boilOvers,
      pressure: Math.round(this.pressure * 100) / 100,
      inBurst: this.inBurst(),
      cycleT: Math.round(this.cycleT * 10) / 10,
      flying: this.flying,
      aim: Math.round(this.aim * 100) / 100,
      timeLeft: Math.round(this.timeLeft),
      open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false; this.pumping = false; this.flying = false;
    this.game.gfx.scene.remove(this.group);
    this.ventGeo?.dispose();
    this.steam.geometry.dispose();
    this.crateGeo.dispose();
    this.steamMat.dispose();
    this.rings.dispose();
    this.ventRing.remove();
    this.aimRing.remove();
    this.hud?.remove();
    delete (this.game as any).geyserCatapult;
  }
}
