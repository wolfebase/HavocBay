/**
 * Bridge Gap Jump: clear the bay, keep the car.
 * At the south approach to Fortuna Bridge (x=-410, launch pad z=492;
 * positions from IslandLayout + bridgeProfile). Mark the gap, cross the
 * launch line southbound over 15 m/s and the deck kicks you airborne.
 * Land in the blipped target ring for PAY.petty, over 25 m/s for PAY.job.
 * The far landing deck BREATHES: it heaves 1 m (peak to peak) on a 20 s
 * cycle, and the tide - a 240 s cycle read off game.time, never the
 * showreel clock - pushes the ring up to 1 m farther at high tide, so a
 * jump that worked a minute ago may miss now. Land while the deck is
 * rising and the payout doubles. Dusk 17:00-21:00 gusts (30%) shift the
 * ring 5 m sideways. Off the deck or into the water costs a 15 s tow.
 * The wind picks the gap: on a 6 s cycle (scaled by game.weather?.wind)
 * the ring swings closer or farther, so the launch matters - a launch
 * on a narrow gap pays double, a launch on a wide gap that still lands
 * in the ring costs 10 s with no pay. Wait for the narrow window.
 * A sports jump car is spawned at the pad via game.spawnVehicle.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';import { prop } from '../render/PropInst';

import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { BRIDGE, bridgeProfile } from '../world/IslandLayout';

const BX = BRIDGE.x; // -410
const PAD_Z = 492;
const GAP_Z0 = 500.5; // deck start (BRIDGE.z0)
const TARGET_Z = 565;
const RING_R = 6;
const NEAR = 280;
const MIN_SPEED = 15;
const FAST_SPEED = 25;
const TOW_TIME = 15;
const AIR_TIMEOUT = 7;
const HEAVE_AMP = 0.5; // 1 m peak to peak
const HEAVE_PERIOD = 20; // seconds
const TIDE_PERIOD = 240; // seconds, off game.time (real seconds)
const TIDE_MAX = 1; // gap widens up to 1 m at high tide
const WIND_PERIOD = 6; // seconds: ring swings narrow <-> wide on this cycle
const WIND_NARROW = -0.8; // windExtra <= this: launch pays double
const WIND_WIDE = 1.0; // windExtra >= this: ring landing costs 10 s, no pay
const WIDE_COST = 10; // seconds of tow wait after a wide-gap ring landing

type State = 'idle' | 'armed' | 'air' | 'tow';

export class BridgeGapJump implements System {
  static anchor = { x: -410, z: 459, r: 70 };
  private group = new THREE.Group();
  private padMesh: THREE.Mesh | null = null; // 'gap-pad': run only, rails stay out of the lanes when idle
  private padRing!: InstHandle;
  private targetRing!: InstHandle;
  private targetInner!: InstHandle;
  private targetBeam!: InstHandle;
  private cones: InstHandle[] = [];
  private blip: Blip = { x: BX, z: PAD_Z, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private state: State = 'idle';
  private prevZ = PAD_Z;
  private prevSpeed = 0;
  private wasAir = false;
  private airT = 0;
  private entrySpeed = 0;
  private targetX = BX;
  private gust = false;
  private towT = 0;
  private jumps = 0;
  private bestSpeed = 0;
  private el = 0;
  private deckYfn: (z: number) => number;
  private deckGroup = new THREE.Group(); // far landing deck: heaves with the tide cycle
  private coneZ: number[] = [];
  private heave = 0;
  private rising = false;
  private tideExtra = 0; // 0..1 m: ring pushed farther at high tide
  private windExtra = 0; // -amp..+amp m: 6 s wind swing, negative = narrower gap
  private windAmp = 1.6;
  private launchWindExtra = 0; // wind swing snapshotted at launch: the launch is what counts
  private launchNarrow = false;
  private launchWide = false;
  private penaltyTow = false; // wide-gap cost: 10 s wait, car is not teleported
  private lastRingKind = '';
  private lastPadKind = '';
  private jumpCar: Vehicle | null = null;
  private jumpCarSpawned = false;
  private doubles = 0;

  constructor(private game: Game) {
    (game as any).bridgeGapJump = this;
    this.group.name = 'bridge-gap-jump';
    game.gfx.scene.add(this.group);
    this.deckGroup.name = 'bridge-gap-landing-deck';
    this.group.add(this.deckGroup);
    props.add(this.group, 'neon', { x: BX - 13.5, y: 4.2, z: PAD_Z + 11, rotY: Math.PI / 2, text: 'BRIDGE GAP', color: 0x3cdc5a });
    props.add(this.group, 'lamp', { x: BX + 13.5, z: PAD_Z + 11 });
    props.add(this.group, 'barrier', { x: BX - 13.5, z: PAD_Z + 10, rotY: 0.15, color: 0xff5533 });
    props.add(this.group, 'barrier', { x: BX + 13.5, z: PAD_Z + 10, rotY: -0.15, color: 0xff5533 });
    // Deck profile (sampled once): BridgePbr/Bridge.ts use the same graded
    // curve, so rings sit on the real deck instead of floating over the bay.
    const prof = bridgeProfile();
    const zs = prof.pts.map((p) => p[1]);
    this.deckYfn = (z: number) => {
      if (z <= zs[0]) return prof.y[0];
      const i = Math.min(zs.length - 2, Math.max(0, Math.floor((z - zs[0]) / 4)));
      const t = Math.min(1, Math.max(0, (z - zs[i]) / (zs[i + 1] - zs[i])));
      return prof.y[i] + (prof.y[i + 1] - prof.y[i]) * t;
    };
    this.load();
    this.build();
    this.padRing = inst.add('ring', { x: BX, y: 0.06, z: PAD_Z, scale: 4, color: 0xffd23f, owner: this.group });
    this.targetRing = inst.add('ring', { x: BX, y: this.deckYfn(TARGET_Z) + 0.08, z: TARGET_Z, scale: RING_R, color: 0x3cdc5a, owner: this.group });
    this.targetInner = inst.add('ringThin', { x: BX, y: this.deckYfn(TARGET_Z) + 0.07, z: TARGET_Z, scale: RING_R - 1.6, color: 0xffffff, owner: this.group });
    this.targetBeam = inst.add('beam', { x: BX, y: this.deckYfn(TARGET_Z), z: TARGET_Z, sx: 2, sy: 18, sz: 2, color: 0x3cdc5a, owner: this.group });
    this.targetRing.setVisible(false); this.targetInner.setVisible(false); this.targetBeam.setVisible(false);
    for (let i = 0; i < 6; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const z = GAP_Z0 + 6 + Math.floor(i / 2) * 18;
      this.coneZ.push(z);
      this.cones.push(inst.add(prop('cone'), { x: BX + side * 11, y: this.deckYfn(z), z, owner: this.group }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.state !== 'idle') this.end(false, 'Down at the bridge - jump over'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'bridge-gap', name: 'BRIDGE GAP', glyph: 'B', bg: '#1d5c6b',
        rows: () => [
          { t: 'Bridge Gap Jump', s: this.state === 'idle' ? `Pad at -410, 492 - ${this.windLabel()} - gap ${this.gapLabel()} m - ring pays ${PAY.petty}, over 25 m/s pays ${PAY.job}, narrow/rising doubles, wide costs 10 s` : this.state === 'armed' ? `Gap marked - ${this.windLabel()} - flat out over 15 m/s, launch on NARROW` : this.state === 'air' ? `Airborne - launched ${this.launchWide ? 'WIDE: costs 10 s' : this.launchNarrow ? 'NARROW: double pay' : 'normal'} - aim for the ring` : `Waiting ${Math.ceil(this.towT)}s`, c: '#3cdc5a' },
          { t: 'Mark the gap', s: this.state === 'idle' ? `Need ${MIN_SPEED} m/s, fast pays ${PAY.job} dollars` : 'Jump live', act: () => this.arm() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private load() {
    try { const s = JSON.parse(localStorage.getItem('havocbay-bridge-gap') ?? '{}'); this.bestSpeed = Math.max(0, Number(s.bestSpeed) || 0); this.jumps = Math.max(0, Number(s.jumps) || 0); } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-bridge-gap', JSON.stringify({ bestSpeed: this.bestSpeed, jumps: this.jumps })); } catch { /* private mode */ }
  }

  private build() {
    const pad: THREE.BufferGeometry[] = [];
    const edge: THREE.BufferGeometry[] = [];
    const posts: THREE.BufferGeometry[] = [];
    const push = (list: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); list.push(g);
    };
    // Launch pad: chevron strip + side rails on the flat approach.
    for (let i = 0; i < 4; i++) push(pad, BX, 0.07, PAD_Z - 4 + i * 2.2, 8, 0.14, 1.1);
    push(pad, BX - 5.2, 0.5, PAD_Z - 3, 0.5, 1, 10); push(pad, BX + 5.2, 0.5, PAD_Z - 3, 0.5, 1, 10);
    // Gap edges: red/white deck stripes from deck start to past the target.
    for (let i = 0; i < 7; i++) {
      const z = GAP_Z0 + 3 + i * 10;
      const y = this.deckYfn(z);
      push(edge, BX - 10.4, y + 0.07, z, 1.6, 0.14, 4);
      push(edge, BX + 10.4, y + 0.07, z, 1.6, 0.14, 4);
    }
    // Banner posts on the kerbs flanking the launch line (beam above the chase camera, which rides about 5 m up).
    push(posts, BX - 10, 4.1, PAD_Z + 9.7, 0.5, 8.2, 0.5);
    push(posts, BX + 10, 4.1, PAD_Z + 9.7, 0.5, 8.2, 0.5);
    push(posts, BX, 8.4, PAD_Z + 9.7, 20.6, 0.6, 0.6);
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material, name: string) => {
      const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
      if (!geo) return null;
      const mesh = new THREE.Mesh(geo, mat); mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.group.add(mesh);
      return mesh;
    };
    this.padMesh = mk(pad, mats.std({ color: 0xffd23f, roughness: 0.6, emissive: 0xffaa00, emissiveIntensity: 0.5 }), 'gap-pad');
    if (this.padMesh) this.padMesh.visible = false; // run only: rails leave the lanes until a jump is marked
    mk(edge, mats.std({ color: 0xff4433, roughness: 0.7, emissive: 0xcc2200, emissiveIntensity: 0.35 }), 'gap-edges');
    mk(posts, mats.std({ color: 0x3cdc5a, roughness: 0.6, emissive: 0x22bb55, emissiveIntensity: 0.6 }), 'gap-banner');
    this.buildDeck();
  }

  /** Movable far deck: plate + edge rails + chevrons, built in absolute
   *  coordinates inside deckGroup, which update() offsets by the heave. */
  private buildDeck() {
    const plate: THREE.BufferGeometry[] = [];
    const stripe: THREE.BufferGeometry[] = [];
    const push = (list: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); list.push(g);
    };
    const cy = this.deckYfn(TARGET_Z);
    push(plate, BX, cy + 0.18, TARGET_Z, 20, 0.36, 30); // landing plate
    push(plate, BX, cy - 1.1, TARGET_Z - 13, 2, 2.6, 2); // pylons under the plate
    push(plate, BX, cy - 1.1, TARGET_Z + 13, 2, 2.6, 2);
    push(plate, BX - 8.5, cy - 0.4, TARGET_Z, 1, 1.4, 28);
    push(plate, BX + 8.5, cy - 0.4, TARGET_Z, 1, 1.4, 28);
    for (let i = 0; i < 4; i++) push(stripe, BX, cy + 0.38, TARGET_Z - 11 + i * 7.5, 8, 0.08, 1.4);
    push(stripe, BX - 9.4, cy + 0.38, TARGET_Z, 0.8, 0.08, 30);
    push(stripe, BX + 9.4, cy + 0.38, TARGET_Z, 0.8, 0.08, 30);
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material, name: string) => {
      const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat); mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.deckGroup.add(mesh);
    };
    mk(plate, mats.std({ color: 0x4a5560, roughness: 0.55, metalness: 0.45 }), 'gap-landing-plate');
    mk(stripe, mats.std({ color: 0xffd23f, roughness: 0.6, emissive: 0xffaa00, emissiveIntensity: 0.5 }), 'gap-landing-stripes');
  }

  /** Recompute heave / rising / tide from game.time (real seconds, so the
   *  showreel clock jump never resets the deck). Cheap: two trig calls. */
  private deckState() {
    const ph = (this.game.time % HEAVE_PERIOD) / HEAVE_PERIOD;
    const s = Math.sin(ph * Math.PI * 2);
    this.heave = s * HEAVE_AMP;
    this.rising = Math.cos(ph * Math.PI * 2) > 0.1;
    const tp = (this.game.time % TIDE_PERIOD) / TIDE_PERIOD;
    this.tideExtra = (0.5 - 0.5 * Math.cos(tp * Math.PI * 2)) * TIDE_MAX;
    // Wind gap: 6 s sine off game.time, amplitude scaled by live weather
    // wind (game.weather?.wind, m/s). No weather yet -> fixed 1.6 m swing,
    // so narrow and wide windows always exist. Calm = gentle, storm = big.
    const wx = (this.game as any).weather;
    const w = wx?.wind as THREE.Vector3 | undefined;
    if (w) this.windAmp = Math.min(2.6, Math.max(1.0, 0.8 + Math.hypot(w.x, w.z) * 0.22));
    else this.windAmp = 1.6;
    this.windExtra = Math.sin(((this.game.time % WIND_PERIOD) / WIND_PERIOD) * Math.PI * 2) * this.windAmp;
  }
  private effTargetZ() { return TARGET_Z + this.tideExtra + this.windExtra; }
  private highTide() { return this.tideExtra > 0.7; }
  private windKind(): 'narrow' | 'wide' | 'normal' { return this.windExtra <= WIND_NARROW ? 'narrow' : this.windExtra >= WIND_WIDE ? 'wide' : 'normal'; }
  private windLabel() { return `WIND ${this.windKind().toUpperCase()} ${this.windExtra >= 0 ? '+' : ''}${this.windExtra.toFixed(1)}m`; }
  private gapLabel() { const g = this.tideExtra + this.windExtra; return `${g >= 0 ? '+' : ''}${g.toFixed(1)}`; }
  private deckLabel() { return this.rising ? `RISING ${this.heave >= 0 ? '+' : ''}${this.heave.toFixed(1)}m` : `SINKING ${this.heave >= 0 ? '+' : ''}${this.heave.toFixed(1)}m`; }

  private spawnJumpCar() {
    if (this.jumpCarSpawned || this.disposed) return;
    this.jumpCarSpawned = true;
    if (!('sports' in VEHICLE_SPECS)) return;
    try {
      const v = this.game.spawnVehicle('sports', new THREE.Vector3(BX, this.deckYfn(PAD_Z - 12) + 0.9, PAD_Z - 12), 0, 0xffd23f);
      v.input.handbrake = true;
      this.jumpCar = v;
    } catch { /* spawn optional: any car still works */ }
  }

  debug() {
    return { active: this.state !== 'idle', visible: this.group.visible, state: this.state, gust: this.gust, targetX: this.targetX, targetZ: Math.round(this.effTargetZ() * 10) / 10, entrySpeed: Math.round(this.entrySpeed), bestSpeed: Math.round(this.bestSpeed), jumps: this.jumps, deckHeave: Math.round(this.heave * 100) / 100, rising: this.rising, tideExtra: Math.round(this.tideExtra * 100) / 100, highTide: this.highTide(), windExtra: Math.round(this.windExtra * 100) / 100, windKind: this.windKind(), windAmp: Math.round(this.windAmp * 100) / 100, launchWindExtra: Math.round(this.launchWindExtra * 100) / 100, launchNarrow: this.launchNarrow, launchWide: this.launchWide, penaltyTow: this.penaltyTow, doubles: this.doubles, jumpCar: !!this.jumpCar && !this.jumpCar.destroyed };
  }
  busy() { return this.state === 'armed' || this.state === 'air' || this.state === 'tow'; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private arm() {
    if (this.state !== 'idle' || this.disposed) return;
    const v = this.game.player.vehicle as Vehicle | null | undefined;
    if (!v) { this.game.hud.toast('NEED A CAR', 'Drive to the pad to mark the gap'); return; }
    const h = this.game.gfx.timeOfDay;
    this.gust = h >= 17 && h < 21 && Math.random() < 0.3;
    this.targetX = BX + (this.gust ? (Math.random() < 0.5 ? -5 : 5) : 0);
    const tz = this.effTargetZ();
    const ty = this.deckYfn(tz) + this.heave + 0.08;
    this.targetRing.set(this.targetX, ty, tz, RING_R);
    this.targetInner.set(this.targetX, ty - 0.01, tz, RING_R - 1.6);
    this.targetBeam.set(this.targetX, ty - 0.08, tz, 2);
    this.targetRing.setVisible(true); this.targetInner.setVisible(true); this.targetBeam.setVisible(true);
    this.lastRingKind = '';
    this.state = 'armed'; this.prevZ = v.position.z; this.wasAir = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'bridge-gap-jump', text: 'Bridge Gap Jump - cross the launch line over 15 m/s, launch on a narrow wind gap' });
    this.game.hud.toast('GAP MARKED', this.gust ? 'Dusk gust - ring shifted 5 m! Build speed over 15 m/s' : this.highTide() ? `High tide - gap widened ${this.tideExtra.toFixed(1)} m, ring at ${Math.round(tz)}` : `Wind gap: ${this.windLabel()} - launch on NARROW for double, avoid WIDE`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* audio optional */ }
  }

  private launch(v: Vehicle) {
    this.entrySpeed = Math.abs(v.speed);
    this.launchWindExtra = this.windExtra; this.launchNarrow = this.windExtra <= WIND_NARROW; this.launchWide = this.windExtra >= WIND_WIDE;
    this.airT = 0; this.wasAir = false; this.state = 'air';
    // Deck kick: vertical impulse scaled by mass, a touch more for fast
    // entries, plus a boost off a rising deck - the landing deck breathes.
    try {
      const mass = v.spec?.mass ?? 1400;
      v.body.applyImpulse({ x: 0, y: mass * (5.5 + Math.min(2.5, this.entrySpeed * 0.08) + (this.rising ? 1.2 : 0)), z: 0 }, true);
    } catch { /* physics optional - air logic still scores */ }
    this.game.hud.toast('AIRBORNE', `Entry ${Math.round(this.entrySpeed)} m/s - launched ${this.launchWide ? `WIDE ${this.launchWindExtra >= 0 ? '+' : ''}${this.launchWindExtra.toFixed(1)}m: ring costs 10 s` : this.launchNarrow ? `NARROW ${this.launchWindExtra.toFixed(1)}m: double pay` : 'normal wind'} - deck ${this.deckLabel()}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactPunch_medium_002.ogg', { volume: 0.5, position: v.position }); } catch { /* audio optional */ }
  }

  private end(ok: boolean, msg: string) {
    this.state = 'idle'; this.gust = false; this.targetX = BX; this.penaltyTow = false;
    this.targetRing.setVisible(false); this.targetInner.setVisible(false); this.targetBeam.setVisible(false);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'bridge-gap-jump' });
    this.setHud('');
  }

  private pay(amt: number, reason: string) {
    this.game.bus.emit('cash', { amount: amt, reason });
    if (amt >= PAY.job) { try { this.game.wanted?.addHeat(25); } catch { /* wanted optional */ } }
  }

  private land(v: Vehicle) {
    const p = v.position;
    const tz = this.effTargetZ();
    const d = Math.hypot(p.x - this.targetX, p.z - tz);
    this.jumps++;
    if (this.entrySpeed > this.bestSpeed) this.bestSpeed = this.entrySpeed;
    this.save();
    if (d <= RING_R) {
      // Wide-gap launch: even in the ring, no pay - 10 s cost instead.
      if (this.launchWide) { this.wideCost(); return; }
      // Double: narrow wind gap at launch, or a rising deck at touchdown.
      const dbl = this.launchNarrow || this.rising;
      if (dbl) this.doubles++;
      const fast = this.entrySpeed > FAST_SPEED;
      const base = fast ? PAY.job : PAY.petty;
      const amt = dbl ? base * 2 : base;
      this.pay(amt, this.launchNarrow ? 'bridge gap narrow-wind double' : dbl ? 'bridge gap rising-deck double' : fast ? 'bridge gap fast landing' : 'bridge gap landing');
      this.game.hud.toast(this.launchNarrow ? 'NARROW GAP x2' : dbl ? 'RISING DECK x2' : fast ? 'GAP CLEARED FAST' : 'IN THE RING', `+${amt} dollars${this.launchNarrow ? ' (double - narrow wind gap)' : dbl ? ' (double - deck was rising)' : ''} - ${Math.round(this.entrySpeed)} m/s in the ring`);
      this.end(true, '');
    } else if (d <= RING_R + 6) {
      this.game.hud.toast('CLOSE - NO PAY', `Ring missed by ${Math.round(d - RING_R)} m - mark it again`);
      this.end(false, '');
    } else {
      this.game.hud.toast('SHORT / LONG', 'You cleared the deck but missed the ring - try again');
      this.end(false, '');
    }
  }

  /** Wide wind gap at launch + ring landing: no pay, 10 s wait, car stays. */
  private wideCost() {
    this.state = 'tow'; this.towT = WIDE_COST; this.penaltyTow = true;
    this.targetRing.setVisible(false); this.targetInner.setVisible(false); this.targetBeam.setVisible(false);
    this.game.bus.emit('mission', { kind: 'fail', id: 'bridge-gap-jump' });
    this.game.hud.toast('WIDE GAP - COST 10s', `Wind gap was +${this.launchWindExtra.toFixed(1)} m at launch - no pay, wait ${WIDE_COST} s and time the narrow wind`);
    this.setHud('');
  }

  private tow(reason: string) {
    this.state = 'tow'; this.towT = TOW_TIME; this.penaltyTow = false;
    this.targetRing.setVisible(false); this.targetInner.setVisible(false); this.targetBeam.setVisible(false);
    this.game.bus.emit('mission', { kind: 'fail', id: 'bridge-gap-jump' });
    this.game.hud.toast('IN THE WATER', `${reason} - tow truck in ${TOW_TIME} seconds`);
  }

  private towDone() {
    if (this.penaltyTow) {
      this.penaltyTow = false; this.state = 'idle'; this.gust = false; this.targetX = BX; this.setHud('');
      this.game.hud.toast('WIND SETTLED', 'Gap can be marked again - launch on a narrow wind gap for double');
      return;
    }
    const v = this.game.player.vehicle as Vehicle | null | undefined;
    if (v && !v.destroyed) {
      try {
        v.body.setTranslation({ x: BX, y: this.deckYfn(PAD_Z) + 1.2, z: PAD_Z - 6 }, true);
        v.body.setLinvel({ x: 0, y: 0, z: 0 }, true); v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        this.game.hud.toast('TOWED BACK', 'Car recovered at the launch pad');
      } catch { /* car may be wrecked - tow still ends */ }
    }
    this.state = 'idle'; this.gust = false; this.targetX = BX; this.setHud('');
  }

  update(dt: number) {
    this.deckState();
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - BX, dz = cam.z - 459;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (this.padMesh) this.padMesh.visible = near && this.state !== 'idle';
    this.deckGroup.position.y = this.heave;
    // Landing-deck cones ride the heave with the deck they mark.
    if (near) for (let i = 0; i < this.cones.length; i++) this.cones[i].set(BX + (i % 2 === 0 ? -1 : 1) * 11, this.deckYfn(this.coneZ[i]) + this.heave, this.coneZ[i], 1);
    if (!near && this.state === 'idle') { this.setHud(''); return; }
    if (near && this.state === 'idle') this.spawnJumpCar();
    const v = this.game.player.vehicle as Vehicle | null | undefined;
    // On foot: only dressing + HUD, never offers or blips.
    if (!v || this.game.dead) {
      if (this.state === 'armed' || this.state === 'air') this.end(false, 'Out of the car - jump over');
      this.setHud('');
      return;
    }
    const p = v.position;
    const speed = Math.abs(v.speed);
    const fwd = v.forward?.() ?? new THREE.Vector3(0, 0, 1);
    this.el += dt;

    if (this.state === 'idle') {
      this.padRing.setVisible(near);
      const pk = this.windKind();
      if (near && pk !== this.lastPadKind) { this.lastPadKind = pk; this.padRing.setColor(pk === 'narrow' ? 0x3cdc5a : pk === 'wide' ? 0xff4444 : 0xffd23f); }
      if (near && Math.hypot(p.x - BX, p.z - PAD_Z) < 80) { this.blip.x = BX; this.blip.z = PAD_Z; this.game.frameBlips.push(this.blip); }
      if (near && Math.hypot(p.x - BX, p.z - PAD_Z) < 14) {
        (this.game as any).interact?.offer({
          id: 'bridge-gap-mark', x: BX, y: 1, z: PAD_Z, r: 14, priority: 4, vehicleOk: true,
          label: `Mark the gap jump - over ${MIN_SPEED} m/s, fast pays ${PAY.job} dollars`,
          act: () => this.arm(),
        });
      }
      this.setHud(near ? `BRIDGE GAP - ${this.windLabel()} - gap ${this.gapLabel()} m - ring pays ${PAY.petty}, over ${FAST_SPEED} m/s pays ${PAY.job}, NARROW/rising doubles, WIDE costs ${WIDE_COST}s - jumps ${this.jumps}` : '');
      this.prevZ = p.z;
      return;
    }

    if (this.state === 'tow') {
      this.towT -= dt;
      this.setHud(this.penaltyTow ? `WIDE GAP COST - ${Math.max(0, Math.ceil(this.towT))}s - wait for the narrow wind` : `TOW TRUCK ARRIVING - ${Math.max(0, Math.ceil(this.towT))}s - car stays put, hands off`);
      if (this.towT <= 0) this.towDone();
      this.prevZ = p.z; return;
    }

    // armed: one blip on the (possibly gust-shifted) target ring, riding the heave + tide.
    const tz = this.effTargetZ();
    const wk = this.windKind();
    this.blip.x = this.targetX; this.blip.z = tz; this.blip.color = wk === 'narrow' ? '#3cdc5a' : wk === 'wide' ? '#ff4444' : this.gust ? '#ffaa33' : '#ffd23f';
    this.game.frameBlips.push(this.blip);
    if (wk !== this.lastRingKind) { this.lastRingKind = wk; this.targetRing.setColor(wk === 'narrow' ? 0x3cdc5a : wk === 'wide' ? 0xff4444 : this.gust ? 0xffaa33 : 0x3cdc5a); }
    const pulse = 1 + Math.sin(this.el * 5) * 0.04;
    const ty = this.deckYfn(tz) + this.heave + 0.08;
    this.targetRing.set(this.targetX, ty, tz, RING_R * pulse);
    this.targetInner.set(this.targetX, ty - 0.01, tz, RING_R - 1.6);
    this.targetBeam.set(this.targetX, ty - 0.08, tz, 2);

    if (this.state === 'armed') {
      if (Math.hypot(p.x - BX, p.z - 500) > 90 || p.z < PAD_Z - 30) { this.end(false, 'Jump over - come back to the pad'); this.prevZ = p.z; return; }
      if (this.prevZ < PAD_Z && p.z >= PAD_Z && fwd.z > 0.4) {
        if (speed > MIN_SPEED) this.launch(v);
        else { this.game.hud.toast('TOO SLOW', `Need over ${MIN_SPEED} m/s - you crossed at ${Math.round(speed)} m/s`); this.end(false, ''); }
      }
      this.setHud(`GAP MARKED - ${this.windLabel()} - ${Math.round(speed)} m/s (need ${MIN_SPEED}+)${this.gust ? ' - DUSK GUST: ring shifted 5 m' : ''} - launch on NARROW for double, WIDE costs ${WIDE_COST}s`);
      this.prevZ = p.z;
      return;
    }

    // air: off-deck / into the water, or land past the launch. The landing
    // surface is the heaving deck, so thresholds follow the heave live.
    this.airT += dt;
    if (p.z > GAP_Z0 && Math.abs(p.x - BX) > 13.5) { this.tow('Off the deck into the bay'); return; }
    if (p.z > GAP_Z0 && p.y < 1.0) { this.tow('Water landing'); return; }
    const deckY = this.deckYfn(p.z) + this.heave;
    if (p.y > deckY + 1.7) this.wasAir = true;
    if ((this.wasAir && p.y <= deckY + 0.9) || p.z >= this.effTargetZ() + 3 || this.airT > AIR_TIMEOUT) this.land(v);
    else this.setHud(`AIRBORNE ${this.airT.toFixed(1)}s - launched ${this.launchWide ? 'WIDE (10 s cost)' : this.launchNarrow ? 'NARROW (double)' : 'normal'} - ring at ${Math.round(this.targetX)}, ${Math.round(this.effTargetZ())}${this.gust ? ' (gust shift!)' : ''}`);
    this.prevZ = p.z;
  }

  dispose() {
    this.disposed = true;
    if (this.jumpCar && !this.jumpCar.destroyed && this.game.player.vehicle !== this.jumpCar) { try { this.game.removeVehicle(this.jumpCar); } catch { /* already gone */ } }
    this.jumpCar = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.padRing?.remove(); this.targetRing?.remove(); this.targetInner?.remove(); this.targetBeam?.remove();
    for (const c of this.cones) c.remove();
    this.hud?.remove();
    delete (this.game as any).bridgeGapJump;
  }
}
