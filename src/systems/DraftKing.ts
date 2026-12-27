import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { props, chamferBox } from '../render/PropKit';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { steerLane } from '../ai/steerTo';

// The fun is feel: the slipstream only holds inside a tight speed band behind the rival,
// so you steer by the pull, not by a checkpoint list. One offer starts a 120 s run for
// PAY.petty; 6 clean 3 s holds in the band pay PAY.job. Leaving a built hold costs 10 s.
const CX = 30, CZ = -148.5;
const ROAD_Z = -164;
const FRONT_Z = ROAD_Z + 11.4; // stone draft front on the pavement north of the road
const LANE_Z = ROAD_Z - 6.4;   // rival lane, eastbound
const NEAR = 300;
const RUN_TIME = 120;
const HOLD_NEED = 3;           // seconds in the band for one clean hold
const HOLDS_TO_WIN = 6;
const BAND_GAP_MIN = 4, BAND_GAP_MAX = 12; // metres behind the rival
const BAND_LAT = 3;            // metres off the rival lane
const BAND_SPEED = 13;         // km/h either side of the rival's speed
const RIVAL_SPEED = 27;        // m/s fallback if the rival car is gone

const _c = new THREE.Color();
const _fwd = new THREE.Vector3();

function tinted(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  _c.setHex(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = _c.r; a[i * 3 + 1] = _c.g; a[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class DraftKing implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  static spot = [37, 2.8, -157, 30, 1.1, -148.5];
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // run-only PropKit dress, hidden at rest
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: FRONT_Z, color: '#22ff66', size: 9 };
  private ring: InstHandle;
  private lampMat = mats.unique({ color: 0x1a1405, emissive: 0xffc832, emissiveIntensity: 1.2, roughness: 0.4 });
  private lampGeo: THREE.BufferGeometry | null = null;
  private active = false;
  private left = RUN_TIME;
  private holds = 0;
  private holdT = 0;      // seconds in the band on the current hold
  private cooldown = 0;   // breathe after a hold before another can build
  private inBand = false;
  private rival: Vehicle | null = null;
  private rivalX = 0;
  private ringShown = false;
  private lastRingX = 1e9;
  private lastRingColor = -1;

  constructor(private game: Game) {
    (game as any).draftKing = this;
    this.group.name = 'draft-king';
    this.runGroup.name = 'draft-king-run'; this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.buildFront();
    this.buildRunDress();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: FRONT_Z + 2.5, scale: 3, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#7dff9a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'draft', name: 'DRAFT', glyph: 'D', bg: '#14532d',
      rows: () => this.active
        ? [{ t: 'Slipstream Hold', s: `${this.holds}/${HOLDS_TO_WIN} holds - ${Math.ceil(this.left)}s left`, c: '#7dff9a' },
           { t: 'End run', s: 'Give up the hold', act: () => this.stop(false) }]
        : [{ t: 'Draft King', s: `Hold the band for ${HOLDS_TO_WIN} clean holds - ${PAY.job} dollars`, c: '#7dff9a' },
           { t: 'Start a run', s: `${PAY.petty} dollars - 120 seconds`, act: () => this.start() }],
    });
  }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  /** One merged mesh: stone draft front, green/gold slipstream rail, speed board. */
  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      geo.translate(x, y, z); parts.push(tinted(geo, hex));
    };
    add(chamferBox(26, 1.6, 0.8), CX, 0.8, FRONT_Z, 0x9a958a);          // Crown Heights stone wall
    add(chamferBox(26.6, 0.28, 1.1), CX, 1.74, FRONT_Z, 0x6b5a2e);     // gold cap
    for (let i = 0; i < 7; i++) add(chamferBox(0.55, 1.7, 1.0), CX - 11 + i * 3.67, 0.85, FRONT_Z, 0x847e72);
    // slipstream rail: alternating green / gold segments on the road-facing face
    for (let i = 0; i < 12; i++) add(chamferBox(1.9, 0.16, 0.12), CX - 10.4 + i * 1.88, 0.95, FRONT_Z - 0.48, i % 2 ? 0xd8a51f : 0x22ff66);
    add(chamferBox(0.3, 0.16, 0.12), CX - 12.6, 0.95, FRONT_Z - 0.48, 0x22ff66);
    add(chamferBox(0.3, 0.16, 0.12), CX + 12.6, 0.95, FRONT_Z - 0.48, 0x22ff66);
    // speed board: post + dark board with a gold frame, above the wall
    add(chamferBox(0.28, 1.5, 0.28), CX + 9, 2.6, FRONT_Z, 0x6b5a2e);
    add(chamferBox(4.4, 1.15, 0.18), CX + 9, 3.45, FRONT_Z, 0x1a2220);
    add(chamferBox(4.6, 0.14, 0.2), CX + 9, 4.1, FRONT_Z, 0xd8a51f);
    add(chamferBox(4.6, 0.14, 0.2), CX + 9, 2.8, FRONT_Z, 0xd8a51f);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // the one moving light: a front lamp on its own unique emissive material
    this.lampGeo = new THREE.BoxGeometry(0.55, 0.55, 0.22);
    const lamp = new THREE.Mesh(this.lampGeo, this.lampMat);
    lamp.position.set(CX - 9, 2.15, FRONT_Z - 0.5); lamp.castShadow = false;
    lamp.matrixAutoUpdate = false; lamp.updateMatrix();
    this.group.add(lamp);
    props.add(this.group, 'neon', { x: CX, y: 2.35, z: FRONT_Z - 0.55, rotY: Math.PI, text: 'DRAFT', color: 0x22ff66 });
  }

  /** Six PropKit props, run only - at rest the DRAFT neon and the one ring are all that show. */
  private buildRunDress() {
    props.add(this.runGroup, 'lamp', { x: CX - 13, z: FRONT_Z + 1.6 });
    props.add(this.runGroup, 'floodlight', { x: CX + 13, z: FRONT_Z + 1.6 });
    props.add(this.runGroup, 'cones', { x: CX - 4, z: FRONT_Z + 2.2, rotY: Math.PI / 2, color: 0x22ff66 });
    props.add(this.runGroup, 'sign', { x: CX - 9, z: FRONT_Z + 1.4, rotY: Math.PI, text: 'SLIPSTREAM', color: 0x22ff66 });
    props.add(this.runGroup, 'barrier', { x: CX + 9, z: FRONT_Z + 1.4, rotY: Math.PI / 2, color: 0x22ff66 });
  }

  private clearRival() {
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) {
      try { this.game.removeVehicle(this.rival); } catch { /* already gone */ }
    }
    this.rival = null;
  }

  private start() {
    if (this.active || this.disposed || this.game.dead) return;
    const pv = this.game.player.vehicle;
    if (!pv || pv.destroyed) { this.game.hud.toast('NEED A CAR', 'Get in a car, then start the Slipstream Hold'); return; }
    if (!charge(this.game, PAY.petty, 'draft king entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.clearRival();
    const x = pv.position.x + 45;
    try {
      const v = this.game.spawnVehicle('sports', new THREE.Vector3(x, 0.9, LANE_Z), Math.PI / 2, 0xd8322a);
      v.input.handbrake = false; v.input.throttle = 1;
      this.rival = v;
    } catch { this.rival = null; }
    this.rivalX = x;
    this.active = true; this.left = RUN_TIME; this.holds = 0; this.holdT = 0; this.cooldown = 0;
    this.inBand = false; this.lastRingX = 1e9;
    this.runGroup.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'draft-king', text: 'Slipstream Hold - stay 4 to 12 m behind the rival, in its speed band' });
    this.game.hud.toast('SLIPSTREAM HOLD', `6 clean holds pay ${PAY.job} dollars - leaving a hold costs 10 s`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position }); } catch { /* bonus */ }
  }

  private stop(won: boolean) {
    if (!this.active) return;
    this.active = false; this.inBand = false; this.holdT = 0;
    this.runGroup.visible = false;
    this.clearRival();
    this.ring.set(CX, 0.06, FRONT_Z + 2.5, 3); this.ring.setColor(0xffd23f);
    this.setHud('');
    if (won) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'draft-king', text: `6 clean holds - +${PAY.job} dollars` });
      this.game.hud.toast('SLIPSTREAM BANKED', `+${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'draft-king', text: 'Slipstream Hold ended' });
    }
  }

  private win() {
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'draft king slipstream hold' });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6, position: this.game.player.position }); } catch { /* bonus */ }
    this.stop(true);
  }

  private updateRival(d: number) {
    const v = this.rival;
    if (v && !v.destroyed) {
      v.input.throttle = 1; v.input.handbrake = false;
      v.input.steer = steerLane(v, 'z', LANE_Z, 0.7);
      this.rivalX = v.position.x;
      const p = this.game.player.position;
      if (this.rivalX - p.x < -80 || this.rivalX - p.x > 90) { // lost the pair: put the rival back ahead
        try {
          v.body.setTranslation({ x: p.x + 45, y: 1.2, z: LANE_Z }, true);
          v.body.setLinvel({ x: RIVAL_SPEED, y: 0, z: 0 }, true);
        } catch { /* physics busy */ }
        this.rivalX = v.position.x;
      }
    } else {
      this.rivalX += RIVAL_SPEED * d; // no car: the band still drifts east, run on the clock
    }
  }

  private stepBand(d: number) {
    const pv = this.game.player.vehicle;
    const rivalKmh = this.rival && !this.rival.destroyed ? this.rival.speedKmh : RIVAL_SPEED * 3.6;
    const inBand = !!pv && !pv.destroyed && rivalKmh > 40 &&
      this.rivalX - pv.position.x >= BAND_GAP_MIN && this.rivalX - pv.position.x <= BAND_GAP_MAX &&
      Math.abs(pv.position.z - LANE_Z) <= BAND_LAT &&
      Math.abs(pv.speedKmh - rivalKmh) <= BAND_SPEED;
    if (this.cooldown > 0) this.cooldown -= d;
    if (inBand) {
      if (this.cooldown <= 0) {
        this.holdT += d;
        if (this.holdT >= HOLD_NEED) {
          this.holds++; this.holdT = 0; this.cooldown = 1;
          this.game.hud.toast(`HOLD ${this.holds}/${HOLDS_TO_WIN}`, this.holds >= HOLDS_TO_WIN ? 'Banked!' : 'Clean - keep it going');
          try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: pv.position }); } catch { /* bonus */ }
          if (this.holds >= HOLDS_TO_WIN) { this.win(); return; }
        }
      }
    } else if (this.inBand && this.holdT >= 1) {
      this.left -= 10; // a built hold, broken: 10 s off the clock
      this.game.hud.toast('OUT OF THE BAND', '-10 seconds - find the pull again');
    }
    this.inBand = inBand;
    this.holdT = inBand ? this.holdT : 0;
    // the ring is the band spot: 8 m behind the rival, on the lane
    const rx = this.rivalX - 8;
    if (Math.abs(rx - this.lastRingX) > 0.5 || (this.inBand && this.lastRingColor !== 0x22ff66) || (!this.inBand && this.lastRingColor !== 0xffd23f)) {
      this.ring.set(rx, 0.06, LANE_Z, 3);
      this.ring.setColor(this.inBand ? 0x22ff66 : 0xffd23f);
      this.lastRingX = rx; this.lastRingColor = this.inBand ? 0x22ff66 : 0xffd23f;
    }
    if (pv && !pv.destroyed) {
      const lo = Math.max(0, Math.round(rivalKmh - BAND_SPEED)), hi = Math.round(rivalKmh + BAND_SPEED);
      this.setHud(`SLIPSTREAM ${this.holds}/${HOLDS_TO_WIN} - ${Math.ceil(Math.max(0, this.left))}s - ${this.inBand ? `HOLDING ${Math.max(0, Math.ceil(HOLD_NEED - this.holdT))}s` : `BAND ${lo}-${hi} KMH`}`);
    } else this.setHud('SLIPSTREAM - back in a car to keep the hold');
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    if (!this.active && !near) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    // the front lamp pulses, always - the only moving light at rest
    this.lampMat.emissiveIntensity = this.active ? 1.4 + Math.sin(this.game.time * 6) * 0.8 : 1 + Math.sin(this.game.time * 2.4) * 0.45;
    if (!this.active) {
      const p = this.game.player.position;
      if (!this.game.dead && this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
        (this.game as any).interact?.offer({
          id: 'draft-king-hold', x: CX, y: 1, z: FRONT_Z, r: 10, priority: 3, vehicleOk: true,
          label: `Slipstream Hold - ${PAY.petty} dollars, ${HOLDS_TO_WIN} holds in 120s pays ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud(`DRAFT KING - hold 4-12 m behind the rival, in its speed band`);
      } else this.setHud('');
      return;
    }
    this.updateRival(d);
    this.left -= d;
    if (this.left <= 0) { this.stop(false); this.game.hud.toast('TIME UP', 'The slipstream went cold'); return; }
    this.stepBand(d);
    if (!this.active) return; // stepBand may have banked the run
    this.blip.x = this.rivalX; this.blip.z = LANE_Z;
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, holds: this.holds, left: Math.ceil(this.left), inBand: this.inBand, rival: !!this.rival };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearRival();
    this.ring.remove();
    this.lampGeo?.dispose(); this.lampGeo = null;
    this.lampMat.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const mm = o as THREE.Mesh; if (mm.isMesh) mm.geometry.dispose(); });
    delete (this.game as any).draftKing;
  }
}
