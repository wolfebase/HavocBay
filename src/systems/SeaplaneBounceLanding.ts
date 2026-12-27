/**
 * S2083 - Seaplane Bounce Landing. The water picks the bounce.
 * The fun is a hull that bounces: fly low and let the first touch skip the
 * plane forward, then flare only on the second touch. Flaring early stalls
 * the plane into the water (-10 s); a wave bounce also costs 10 s.
 * 4 clean bounces in 5 minutes pays PAY.big. Hours 10:00-18:00, on foot
 * at the FLOAT stall on the flat beach at (620, 568); the lane runs south
 * from there over open water, sampled from city.waterLevel.
 * S2657: the weather wind picks one of three strips (north / centre / south,
 * 60 m bands down the lane) when a run starts; only the lit strip pays, a
 * landing on a dark strip costs 10 s. The wind chooses, you follow.
 * The landing wave rises and falls on a 6 s cycle and picks the touchdown:
 * a touchdown on a rising wave bounces clean (no penalty for flaring
 * early, and a flared second touch arms double pay), a touchdown on a
 * falling wave slides and costs 10 s whatever the flare; on flat water
 * the old flare rules apply. Time the approach to the wave instead of
 * flying straight.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 620, CZ = 640; // lane centre: flat beach at z 568, open water to the south
const STALL_X = 620, STALL_Z = 568; // dry sand, ~27 m north of the shoreline
const NEAR = 300, RUN_S = 300;
const LANE_X = 620, START_Z = 625, END_Z = 805; // flight lane runs south over open water
const SPEED = 11;
const WAVE_PERIOD = 6; // seconds: one full rise and fall
const WAVE_AMP = 0.45; // metres the lane water level moves with the wave
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const STRIP_NAMES = ['NORTH', 'CENTRE', 'SOUTH']; // z bands down the lane
const STRIP_Z0 = [START_Z, START_Z + 60, START_Z + 120];
const STRIP_Z1 = [START_Z + 60, START_Z + 120, END_Z];

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry { return g.index ? g.toNonIndexed() : g; }
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const p = g.attributes.position as THREE.BufferAttribute, c = new THREE.Color(hex);
  const a = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  return tint(flat(new THREE.BoxGeometry(w, h, d).translate(x, y, z)), hex);
}

export class SeaplaneBounceLanding implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private plane!: THREE.Group;
  private prop!: THREE.Mesh;
  private propGeo!: THREE.BufferGeometry;
  private planeGeo!: THREE.BufferGeometry;
  private buoys!: InstBatch;
  private rings!: InstBatch;
  private splash: InstHandle | null = null;
  private waveMark: InstHandle | null = null; // ring under the plane: green rising, red falling
  private buoyXZ: { x: number; z: number }[] = [];
  private ringZ: number[] = [];
  private doublePay = false;
  private strip = 1; // lit strip index: 0 north, 1 centre, 2 south
  private lastWaveColor = -1;
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#35e0ff', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private gy = 0;
  private wy = -0.6; // water level at the lane
  private px = LANE_X; private py = 6; private pz = START_Z; private vy = 0;
  private flare = 0; // 0 pushed down .. 1 fully flared
  private seq = 0; // touches in this approach: 0 = first, 1 = second
  private bounces = 0;
  private timeLeft = RUN_S;
  private checkAcc = 0;
  private t = 0;
  private lastSplashZ = -999;
  private finished = false;

  constructor(private game: Game) {
    (game as any).seaplaneBounceLanding = this;
    try { const y = game.city.heightAt(STALL_X, STALL_Z); if (Number.isFinite(y)) this.gy = y; } catch { /* flat */ }
    try {
      let z = START_Z + 40;
      while (!this.isWater(LANE_X, z) && z < START_Z + 120) z += 8; // first verified water point down-lane
      const w = game.city.waterLevel(LANE_X, z);
      if (w !== null && Number.isFinite(w)) this.wy = w;
    } catch { /* sea fallback */ }
    this.group.name = 'seaplane-bounce-landing';
    this.build();
    this.game.gfx.scene.add(this.group);
    const hud = document.createElement('div');
    hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(hud);
    this.hud = hud;
  }

  private isWater(x: number, z: number): boolean { try { return this.game.city.isWater(x, z); } catch { return false; } }
  private groundY(x: number, z: number): number { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* keep stall ground */ } return this.gy; }
  private dryZ(x: number, z: number): number { let n = 0; while (this.isWater(x, z) && n++ < 6) z -= 4; return z; } // step north off the waterline
  private waterZ(x: number, z: number): number { let n = 0; while (!this.isWater(x, z) && n++ < 8) z += 4; return z; } // step south into open water

  private build() {
    // Shore dressing on dry sand only, each prop at its own ground height.
    const stallZ = this.dryZ(STALL_X - 3, STALL_Z - 3), lampZ = this.dryZ(STALL_X + 4, STALL_Z - 3);
    const neonZ = this.dryZ(STALL_X, STALL_Z - 4), crateZ = this.dryZ(STALL_X - 8, STALL_Z - 3), barrelZ = this.dryZ(STALL_X + 7, STALL_Z - 4);
    props.add(this.group, 'stall', { x: STALL_X - 3, y: this.groundY(STALL_X - 3, stallZ), z: stallZ, rotY: Math.PI / 2, text: 'FLOAT', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: STALL_X + 4, y: this.groundY(STALL_X + 4, lampZ), z: lampZ });
    props.add(this.group, 'neon', { x: STALL_X, y: this.groundY(STALL_X, neonZ) + 4.2, z: neonZ, text: 'FLOAT', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: STALL_X - 8, y: this.groundY(STALL_X - 8, crateZ), z: crateZ, rotY: 0.3, color: 0x35e0ff });
    props.add(this.group, 'barrels', { x: STALL_X + 7, y: this.groundY(STALL_X + 7, barrelZ), z: barrelZ, rotY: -0.2, color: 0xd8322a });

    // One merged seaplane: hull, wings, tail, cabin, floats, trim.
    const parts: THREE.BufferGeometry[] = [];
    parts.push(box(2.2, 1.1, 9, 0, 0, 0, 0xd84a30)); // hull
    parts.push(box(2.4, 0.7, 5.5, 0, 0.45, -0.8, 0xe8e4da)); // upper fuselage
    parts.push(box(11, 0.16, 1.8, 0, 0.9, 0.2, 0x2f6fd8)); // main wing
    parts.push(box(11, 0.12, 1.2, 0, 1.15, 0.2, 0xffd23f)); // wing trim
    parts.push(box(3.6, 0.12, 1.1, 0, 0.7, -4.4, 0x2f6fd8)); // tailplane
    parts.push(box(0.14, 1.3, 1.4, 0, 1.1, -4.4, 0xd84a30)); // fin
    parts.push(box(1.8, 0.6, 2.2, 0, 0.85, 1.2, 0x9fd8e8)); // cabin glass
    parts.push(box(0.5, 0.5, 4.4, -1.5, -0.75, 0.2, 0x3a4148)); // floats
    parts.push(box(0.5, 0.5, 4.4, 1.5, -0.75, 0.2, 0x3a4148));
    parts.push(box(0.6, 0.4, 0.4, -1.5, -0.3, -1.6, 0x222222)); // float struts
    parts.push(box(0.6, 0.4, 0.4, 1.5, -0.3, -1.6, 0x222222));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.planeGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
      mesh.castShadow = false;
      this.plane = new THREE.Group();
      this.plane.add(mesh);
      // Spinning prop on its own small mesh.
      this.propGeo = flat(new THREE.BoxGeometry(0.18, 2.6, 0.08));
      this.prop = new THREE.Mesh(this.propGeo, mats.basic({ color: 0x222222 }));
      this.prop.position.set(0, 0.35, 4.9);
      this.plane.add(this.prop);
      this.group.add(this.plane);
    }
    // Buoy line marking the lane, rings marking the four landing zones: water only.
    this.buoys = inst.batch('cone', 12, { owner: this.group, base: new THREE.Matrix4().makeScale(0.7, 1.4, 0.7), color: 0xff8c2a });
    for (let i = 0; i < 12; i++) {
      const x = LANE_X + (i % 2 ? 7 : -7), z = this.waterZ(x, START_Z + i * 14);
      this.buoyXZ.push({ x, z });
      _m.makeTranslation(x, this.wy + 0.4, z);
      this.buoys.setMatrixAt(i, _m);
    }
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(4, 4, 4), color: 0x35e0ff });
    this.buoys.visible = false; this.rings.visible = false; // lane marks are run only; the shore stall stays
    for (let i = 0; i < 4; i++) {
      const z = this.waterZ(LANE_X, START_Z + 22 + i * 42);
      this.ringZ.push(z);
      _m.makeTranslation(LANE_X, this.wy + 0.12, z);
      this.rings.setMatrixAt(i, _m);
    }
    this.waveMark = inst.add('ring', { x: LANE_X, y: this.wy + 0.15, z: START_Z, scale: 3.5, color: 0x3cdc5a, owner: this.group });
    if (this.waveMark) this.waveMark.setVisible(false);
    this.splash = inst.add('disc', { x: LANE_X, y: this.wy + 0.08, z: START_Z, scale: 3, color: 0xbfefff, owner: this.group });
    if (this.splash) this.splash.setVisible(false);
    this.placePlane();
    this.applyStripColors(); // centre strip lit until the first wind pick
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }

  // One landing wave over the lane: height = sin(2pi * t / 6). Steep rise
  // (cos > 0.35) and steep fall (cos < -0.35) are the two timed zones; near
  // the crest and trough the wave is flat and the old flare rules apply.
  private wavePhase(): number { return this.t * (Math.PI * 2 / WAVE_PERIOD); }
  private waveHeight(): number { return Math.sin(this.wavePhase()); }
  private waveY(): number { return this.wy + this.waveHeight() * WAVE_AMP; }
  private waveState(): number { const c = Math.cos(this.wavePhase()); return c > 0.35 ? 1 : c < -0.35 ? -1 : 0; }
  private waveRising(): boolean { return this.waveState() > 0; }

  // Wind pick, start only: a northward blow lights the north strip, a
  // southward blow the south strip, a light / side wind the centre strip.
  private pickStrip(): number {
    const w = (this.game as any).weather?.wind;
    if (!w || !Number.isFinite(w.z)) return 1;
    if (w.z < -1.5) return 0;
    if (w.z > 1.5) return 2;
    return 1;
  }
  private stripAt(z: number): number {
    for (let i = 0; i < 3; i++) if (z >= STRIP_Z0[i] && z < STRIP_Z1[i]) return i;
    return z < STRIP_Z0[0] ? 0 : 2;
  }
  // Light only the chosen strip's buoys and rings; dark strips go dim.
  // Called on build and on start only - never per frame.
  private applyStripColors() {
    for (let i = 0; i < this.buoyXZ.length; i++) {
      this.buoys.setColorAt(i, _c.setHex(this.stripAt(this.buoyXZ[i].z) === this.strip ? 0x3cdc5a : 0x445566));
    }
    for (let i = 0; i < this.ringZ.length; i++) {
      this.rings.setColorAt(i, _c.setHex(this.stripAt(this.ringZ[i]) === this.strip ? 0xffd23f : 0x334455));
    }
  }

  private start() {
    if (this.active || !this.open()) return;
    this.active = true;
    this.buoys.visible = true; this.rings.visible = true;
    this.bounces = 0; this.timeLeft = RUN_S; this.seq = 0; this.doublePay = false; this.lastWaveColor = -1;
    this.strip = this.pickStrip();
    this.applyStripColors();
    this.px = LANE_X; this.pz = START_Z; this.py = this.wy + 7; this.vy = 0; this.flare = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'seaplane-bounce', text: `Land 4 clean bounces - ${STRIP_NAMES[this.strip]} strip` });
    this.game.hud.toast('FLOAT RUN', `Wind picks the ${STRIP_NAMES[this.strip]} strip - land there. First touch: push down`);
    this.placePlane();
  }

  private finish(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.finished = ok;
    this.buoys.visible = false; this.rings.visible = false; this.waveMark?.setVisible(false);
    if (ok) {
      const amount = this.doublePay ? PAY.big * 2 : PAY.big;
      this.game.bus.emit('cash', { amount, reason: 'seaplane bounce landing' });
      this.game.hud.toast('FOUR CLEAN BOUNCES', `+${amount} dollars${this.doublePay ? ` - DOUBLE PAY, lit ${STRIP_NAMES[this.strip]} strip` : ''}`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'seaplane-bounce' });
    } else {
      this.game.hud.toast('RUN OVER', why);
      this.game.bus.emit('mission', { kind: 'fail', id: 'seaplane-bounce' });
    }
    this.setHud('');
  }

  // Buoys, landing rings and the under-plane marker ride the 6 s wave.
  private bobWaveMarkers() {
    const h = this.waveHeight() * WAVE_AMP;
    for (let i = 0; i < this.buoyXZ.length; i++) {
      _m.makeTranslation(this.buoyXZ[i].x, this.wy + 0.4 + h, this.buoyXZ[i].z);
      this.buoys.setMatrixAt(i, _m);
    }
    for (let i = 0; i < this.ringZ.length; i++) {
      _m.makeTranslation(LANE_X, this.wy + 0.12 + h, this.ringZ[i]);
      this.rings.setMatrixAt(i, _m);
    }
    if (this.waveMark) {
      this.waveMark.set(this.px, this.waveY() + 0.15, this.pz, 3.5);
      const col = this.waveState() > 0 ? 0x3cdc5a : this.waveState() < 0 ? 0xff4444 : 0x35e0ff;
      if (col !== this.lastWaveColor) { this.lastWaveColor = col; this.waveMark.setColor(col); }
    }
  }

  private placePlane() {
    this.plane.position.set(this.px, this.py, this.pz);
    this.plane.rotation.y = 0; // nose (+z local) points south, down the lane
    this.plane.rotation.x = -this.flare * 0.22 + (this.active ? -0.03 : 0);
  }

  private touch() {
    const w = this.waveY(); // water level under the hull right now
    const state = this.waveState();
    // The wave picks the touchdown. A falling wave slides the hull and
    // costs 10 s whatever the flare; a rising wave carries it clean.
    if (state < 0) {
      this.timeLeft -= 10;
      this.game.hud.toast('SLIDING ON FALLING WAVE', '-10 seconds - wait for the rise');
      this.vy = 4.0; this.seq = 0; this.py = w + 2.1;
      this.splashAt(); return;
    }
    // Second touch is a landing: only the wind-lit strip counts. A dark
    // strip costs 10 s and no bounce - fly to the lit strip.
    if (this.seq === 1 && this.stripAt(this.pz) !== this.strip) {
      this.timeLeft -= 10;
      this.game.hud.toast(`DARK ${STRIP_NAMES[this.stripAt(this.pz)]} STRIP`, `-10 seconds - land on the lit ${STRIP_NAMES[this.strip]} strip`);
      this.vy = 4.2; this.seq = 0; this.py = w + 2.2;
      this.splashAt(); return;
    }
    if (state > 0) {
      if (this.seq === 0) {
        // Rising wave: even an early flare is carried, never stalled.
        this.game.hud.toast(this.flare > 0.55 ? 'RISING WAVE - CARRIED!' : 'BOUNCE!', 'Let it carry - flare next touch');
        this.vy = 4.8; this.seq = 1; this.py = w + 2.5;
      } else {
        // Rising landing counts whatever the flare and arms double pay.
        this.bounces++;
        this.doublePay = true;
        this.game.hud.toast(this.bounces >= 4 ? 'FOUR CLEAN' : `CLEAN LANDING ${this.bounces}/4`, 'Rising wave - double pay armed');
        this.vy = 5.2; this.seq = 0; this.py = w + 3.2;
        if (this.bounces >= 4) { this.finish(true, ''); return; }
      }
      this.splashAt(); return;
    }
    // Flat water: the old flare rules.
    if (this.seq === 0) {
      if (this.flare > 0.55) {
        this.timeLeft -= 10;
        this.game.hud.toast('STALLED', '-10 seconds - flare on the second touch only');
        this.vy = 3.2; this.py = w + 1.6; // dips, then climbs back for another first touch
      } else {
        this.game.hud.toast('BOUNCE!', 'Let it carry - flare next touch');
        this.vy = 4.6; this.seq = 1; this.py = w + 2.4;
      }
    } else if (this.flare > 0.5) {
      this.bounces++;
      this.game.hud.toast(this.bounces >= 4 ? 'FOUR CLEAN' : `CLEAN LANDING ${this.bounces}/4`, 'Re-launching down the lane');
      this.vy = 5.2; this.seq = 0; this.py = w + 3.2;
      if (this.bounces >= 4) { this.finish(true, ''); return; }
    } else {
      this.timeLeft -= 10;
      this.game.hud.toast('SKIPPED AGAIN', '-10 seconds - flare now or you keep skipping');
      this.vy = 4.2; this.seq = 0; this.py = w + 2.2;
    }
    this.splashAt();
  }

  private splashAt() {
    if (!this.splash) return;
    if (Math.abs(this.pz - this.lastSplashZ) < 4) return;
    this.lastSplashZ = this.pz;
    this.splash.set(this.px, this.waveY() + 0.08, this.pz, 4);
    this.splash.setVisible(true);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_000.ogg', { volume: 0.4, position: this.plane.position });
    this.game.bus.emit('splash', { position: this.plane.position.clone().setY(this.wy + 0.2), speed: 4 });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const d = Math.min(dt, 0.05);
    this.t += d;
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (!this.active && far) { this.group.visible = false; this.waveMark?.setVisible(false); this.setHud(''); return; }
    this.group.visible = true;
    // Idle: the plane floats at the start of the lane, bobbing with the swell.
    if (!this.active) {
      this.px = LANE_X; this.pz = START_Z;
      this.py = this.waveY() + 0.85 + Math.sin(this.t * 1.1) * 0.1;
      this.prop.rotation.z += d * 2;
      this.waveMark?.setVisible(false);
      this.placePlane();
      // Start offer, on foot only, during opening hours.
      const p = this.game.player;
      const inter = (this.game as any).interact;
      if (inter && p && !p.vehicle && !this.game.dead && this.open() &&
        (p.position.x - STALL_X) ** 2 + (p.position.z - STALL_Z) ** 2 < 36) {
        this.game.frameBlips.push(this.blip);
        inter.offer({
          id: 'seaplane-bounce-start', x: STALL_X, y: this.gy + 1, z: STALL_Z, r: 4, priority: 3,
          label: `Fly the bounce run - ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    // --- flight: plane runs south, player works the flare with W / S ---
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
    const pitch = this.game.input?.axis('KeyS', 'KeyW') ?? 0; // W = flare / climb, S = push down
    this.flare = Math.max(0, Math.min(1, this.flare + pitch * d * 1.6));
    // Natural sink, softened by flare; wind gusts push the hull around.
    const wind = (this.game as any).weather?.wind;
    const gust = wind ? wind.x * 0.08 + Math.sin(this.t * 0.9) * 0.3 : Math.sin(this.t * 0.9) * 0.3;
    this.vy += ((this.flare * 2.6 - 0.9) - this.vy) * Math.min(1, d * 2.2);
    this.py += (this.vy + gust * 0.4) * d;
    this.pz += SPEED * d;
    this.px += Math.sin(this.t * 0.5) * 0.6 * d;
    if (this.py > this.wy + 9) this.py = this.wy + 9;
    if (this.pz > END_Z) { this.pz = START_Z; this.seq = 0; } // loop the lane for the next approach
    this.prop.rotation.z += d * 30;
    this.placePlane();
    this.bobWaveMarkers();
    this.waveMark?.setVisible(true);
    this.game.frameBlips.push(this.blip);
    // Touchdown check 10 Hz only, against the wave level under the hull.
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      if (this.py <= this.waveY() + 0.9 && this.vy < 1.5) this.touch();
    }
    const secs = Math.max(0, Math.ceil(this.timeLeft));
    this.setHud(`${STRIP_NAMES[this.strip]} STRIP - BOUNCES ${this.bounces}/4 - ${secs}s - WAVE ${this.waveState() > 0 ? 'RISING' : this.waveState() < 0 ? 'FALLING' : 'FLAT'} - ${this.seq === 0 ? 'push down' : 'FLARE NOW'}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, bounces: this.bounces, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), seq: this.seq, flare: Number(this.flare.toFixed(2)), open: this.open(), waterY: this.wy, waveRising: this.waveRising(), waveY: Number(this.waveY().toFixed(2)), doublePay: this.doublePay, strip: STRIP_NAMES[this.strip], stripIndex: this.strip, stripZ: [STRIP_Z0[this.strip], STRIP_Z1[this.strip]] };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.splash?.remove();
    this.waveMark?.remove();
    this.buoys?.dispose();
    this.rings?.dispose();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).seaplaneBounceLanding;
  }
}
