import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

// Sunset Shore Last Ferry - the quiet-boarding rebuild.
// The fun is: the ferry is a timetable you can break. You only get aboard
// while the bell is silent, so you sneak the last ferry, not queue for it.
// One ring on the dry sand starts a 120-second run. Board in the quiet and
// 6 quiet boards bank PAY.job; board while the bell rings and it costs 10 s.
const CX = 369, CZ = 600;
const RING_X = 369, RING_Z = 588; // dry-sand boarding ring
const GROUND = -0.6;
const NEAR = 300;
const RUN_T = 120;
const NEED = 6;
const RING_T = 8;   // bell rings this long
const QUIET_T = 12; // then falls silent this long - 6 silences in a run
const CORAL = 0xff6b57, TEAL = 0x37d5ff, CREAM = 0xf2ead8, DARK = 0x18222e, GOLD = 0xffd23f;
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const c = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { c[i * 3] = _c.r; c[i * 3 + 1] = _c.g; c[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return g;
}
function part(hex: number, w: number, h: number, d: number, x: number, y: number, z: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return tint(g, hex);
}
function merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return geo;
}

export class ShoreLastFerry implements System {
  static anchor = { x: 369, z: 600, r: 80 };
  private group = new THREE.Group();
  private ferry = new THREE.Group();
  private ring: InstHandle | null = null;
  private bellMat = mats.unique({ color: 0x223344, emissive: 0x37d5ff, emissiveIntensity: 0.9, roughness: 0.4, metalness: 0.6 });
  private bellPivot = new THREE.Group();
  private myGeos: THREE.BufferGeometry[] = [];
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private blip: Blip = { x: RING_X, z: RING_Z, color: '#37d5ff', size: 9, job: true };
  // run state
  private live = false;
  private timeLeft = 0;
  private quiet = 0;
  private loud = 0;
  // bell state (always cycles, so the place is alive at rest too)
  private ringing = true;
  private bellT = RING_T;
  private bellShown = '';
  private bellSndT = 0;

  constructor(private game: Game) {
    (game as any).shoreLastFerry = this;
    this.group.name = 'shore-last-ferry';
    this.game.gfx.scene.add(this.group);
    this.build();
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(376.5, 0.4, 590.5), Math.PI / 2, CORAL);
      this.car.input.handbrake = true;
    } catch { /* no car this load: the sand front still reads */ }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9feaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    // The ferry on the water: one merged, vertex-coloured hull.
    const hullGeo = merged([
      part(CORAL, 4.4, 1.6, 16, 0, 0.8, 0),          // coral hull
      part(CREAM, 4.6, 0.25, 16.4, 0, 1.7, 0),       // deck
      part(TEAL, 4.2, 0.3, 15.6, 0, 1.92, 0),        // turquoise trim
      part(CREAM, 3.2, 2.2, 6, 0, 2.95, -2),         // cabin
      part(DARK, 3.4, 0.25, 6.4, 0, 4.15, -2),       // roof
      part(DARK, 3.2, 1.0, 0.3, 0, 3.1, 1.1),        // window band
      part(CORAL, 0.9, 2.2, 0.9, 0, 3.6, -5.4),      // funnel
      part(GOLD, 1.0, 0.25, 1.0, 0, 4.75, -5.4),     // funnel cap
      part(GOLD, 0.25, 1.2, 0.25, -1.9, 2.6, 5.6),   // bow poles
      part(GOLD, 0.25, 1.2, 0.25, 1.9, 2.6, 5.6),
      part(TEAL, 0.3, 0.5, 0.3, 0, 2.3, 6.2),        // bow lamp post
    ]);
    if (hullGeo) {
      this.myGeos.push(hullGeo);
      const hull = new THREE.Mesh(hullGeo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.25 }));
      hull.receiveShadow = true;
      this.ferry.add(hull);
    }
    this.ferry.name = 'last-ferry';
    this.group.add(this.ferry);

    // The dry-sand ferry front: a coral bow-piece, gangway planks to the
    // water and two posts, merged into one mesh in world coordinates.
    const frontGeo = merged([
      part(CORAL, 3.6, 1.0, 2.2, RING_X, GROUND + 0.5, RING_Z + 1.4),       // bow block
      part(TEAL, 3.8, 0.18, 2.4, RING_X, GROUND + 1.05, RING_Z + 1.4),      // cap
      part(CREAM, 1.8, 0.14, 7.4, RING_X, GROUND + 0.42, RING_Z + 6.2),     // gangway planks
      part(DARK, 0.18, 2.6, 0.18, RING_X - 2.2, GROUND + 1.3, RING_Z + 0.6), // bell post
      part(DARK, 0.18, 2.6, 0.18, RING_X + 2.2, GROUND + 1.3, RING_Z + 0.6), // lamp post
      part(DARK, 1.1, 0.14, 0.14, RING_X - 2.2, GROUND + 2.65, RING_Z + 0.6), // bell arm
      part(TEAL, 0.3, 0.3, 0.3, RING_X + 2.2, GROUND + 2.45, RING_Z + 0.6),  // lamp socket
    ]);
    if (frontGeo) {
      this.myGeos.push(frontGeo);
      const front = new THREE.Mesh(frontGeo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.2 }));
      front.matrixAutoUpdate = false; front.updateMatrix(); front.receiveShadow = true;
      this.group.add(front);
    }

    // One moving thing: the bell and the gangway lamp share one unique
    // emissive material, so one pulse speaks for both.
    const bellGeo = new THREE.SphereGeometry(0.32, 12, 8);
    this.myGeos.push(bellGeo);
    const bell = new THREE.Mesh(bellGeo, this.bellMat);
    bell.castShadow = false;
    this.bellPivot.position.set(RING_X - 2.2, GROUND + 2.6, RING_Z + 0.6);
    bell.position.y = -0.3;
    this.bellPivot.add(bell);
    this.group.add(this.bellPivot);
    const lampGeo = new THREE.SphereGeometry(0.26, 12, 8);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.bellMat);
    lamp.castShadow = false;
    lamp.position.set(RING_X + 2.2, GROUND + 2.45, RING_Z + 0.6);
    this.group.add(lamp);

    // Six PropKit props, clustered on the dry sand around the ring.
    props.add(this.group, 'neon', { x: RING_X, y: GROUND + 3.6, z: RING_Z - 2.2, rotY: Math.PI, text: 'FERRY', color: TEAL });
    props.add(this.group, 'lamp', { x: RING_X - 6.5, y: GROUND, z: RING_Z - 1.5, rotY: 0.4, color: GOLD });
    props.add(this.group, 'floodlight', { x: RING_X + 7.5, y: GROUND, z: RING_Z + 1, rotY: -0.5, color: GOLD });
    props.add(this.group, 'stall', { x: RING_X - 7, y: GROUND, z: RING_Z + 2.5, rotY: 0.35, text: 'TICKETS', color: TEAL });
    props.add(this.group, 'desk', { x: RING_X + 6.5, y: GROUND, z: RING_Z - 2, rotY: -0.4, text: 'FERRY' });
    props.add(this.group, 'cones', { x: RING_X + 3.5, y: GROUND, z: RING_Z + 5.2, rotY: 0.2, color: CORAL });

    // At rest: one ring (1.5 m) on the dry sand only.
    this.ring = inst.add('ring', { x: RING_X, y: GROUND + 0.08, z: RING_Z, scale: 1.5, color: TEAL, owner: this.group });
  }

  busy(): boolean { return this.live; }
  start() { this.startRun(true); }
  stop() { if (this.live) this.endRun(false); }

  private startRun(free: boolean) {
    if (this.live || this.disposed) return;
    if (!free && !charge(this.game, PAY.petty, 'Last Ferry fare')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.live = true; this.timeLeft = RUN_T; this.quiet = 0; this.loud = 0;
    this.ringing = true; this.bellT = RING_T; this.bellShown = '';
    this.game.bus.emit('mission', { kind: 'start', id: 'last-ferry', text: 'Sneak 6 quiet boards' });
    this.game.hud.toast('THE LAST FERRY', 'Board only while the bell is silent');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(RING_X, 1, RING_Z) });
  }

  private endRun(done: boolean) {
    this.live = false;
    if (done) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'Last Ferry quiet boards' });
      if (this.loud === 0) {
        try { this.game.wanted?.addHeat(-25); } catch { /* heat is a bonus */ }
        this.game.hud.toast('SNEAKED ABOARD', `+${PAY.job} dollars, 25 heat cleared`);
      } else {
        this.game.hud.toast('QUIET BOARDS BANKED', `+${PAY.job} dollars`);
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'last-ferry' });
    } else if (this.timeLeft <= 0 || this.quiet > 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'last-ferry' });
      this.game.hud.toast('THE FERRY LEAVES', `${this.quiet}/${NEED} quiet boards`);
    }
    this.setHud('');
  }

  private board() {
    if (!this.live || this.disposed) return;
    if (this.ringing) {
      this.loud++;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try { this.game.wanted?.addHeat(15); } catch { /* heat is a bonus */ }
      this.game.hud.toast('THE BELL RANG', '-10 seconds, that board was loud');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(RING_X, 1, RING_Z) });
      if (this.timeLeft <= 0) this.endRun(false);
      return;
    }
    this.quiet++;
    this.game.hud.toast('QUIET BOARD', `${this.quiet}/${NEED} - the bell never heard you`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(RING_X, 1, RING_Z) });
    if (this.quiet >= NEED) this.endRun(true);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;

    // Bell cycle always runs near the shore: ring, silence, ring, silence.
    this.bellT -= d;
    if (this.bellT <= 0) {
      this.ringing = !this.ringing;
      this.bellT = this.ringing ? RING_T : QUIET_T;
      this.bellShown = '';
      if (this.live) this.game.hud.toast(this.ringing ? 'BELL RINGING' : 'BELL SILENT', this.ringing ? 'Wait for the quiet' : 'Board now - quietly');
    }
    const bellKey = this.ringing ? 'r' : 's';
    if (bellKey !== this.bellShown) {
      this.bellShown = bellKey;
      this.ring?.setColor(this.ringing ? 0xff5544 : TEAL);
      this.bellMat.emissive.setHex(this.ringing ? 0xff5533 : TEAL);
    }
    this.bellMat.emissiveIntensity = this.ringing ? 1.6 + Math.sin(this.game.time * 18) * 0.8 : 0.9;
    this.bellPivot.rotation.z = this.ringing ? Math.sin(this.game.time * 18) * 0.28 : 0;
    if (this.ringing && this.live) {
      this.bellSndT -= d;
      if (this.bellSndT <= 0) {
        this.bellSndT = 0.6;
        (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.35, position: new THREE.Vector3(RING_X, 1.5, RING_Z) });
      }
    }

    // The ferry bobs at its mooring, always visible from the Show spot.
    const t = this.game.time;
    this.ferry.position.set(CX + Math.sin(t * 0.4) * 1.2, GROUND + 0.2 + Math.sin(t * 1.1) * 0.12, CZ + Math.cos(t * 0.33) * 0.8);
    this.ferry.rotation.y = Math.sin(t * 0.4) * 0.06;

    const p = this.game.player.position;
    const nearRing = (p.x - RING_X) ** 2 + (p.z - RING_Z) ** 2 < 36;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (this.live) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.endRun(false); return; }
      this.setHud(this.ringing
        ? `BELL RINGING - wait  ${this.quiet}/${NEED} - ${Math.ceil(this.timeLeft)}s`
        : `BELL SILENT - BOARD NOW  ${this.quiet}/${NEED} - ${Math.ceil(this.timeLeft)}s`);
      this.game.frameBlips.push(this.blip);
      if (onFoot && nearRing) {
        (this.game as any).interact?.offer({
          id: 'last-ferry-board', x: RING_X, y: 1, z: RING_Z, r: 6, priority: 4,
          label: this.ringing ? `Board LOUD - ${this.quiet}/${NEED} quiet (-10s)` : `Board quietly - ${this.quiet + 1}/${NEED}`,
          act: () => this.board(),
        });
      }
    } else {
      this.setHud('');
      if (onFoot && nearRing) {
        (this.game as any).interact?.offer({
          id: 'last-ferry-start', x: RING_X, y: 1, z: RING_Z, r: 6, priority: 3,
          label: `Sneak the Last Ferry - ${PAY.petty} dollars`,
          act: () => this.startRun(false),
        });
      }
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, ringing: this.ringing, bellSilent: !this.ringing, quiet: this.quiet, loud: this.loud, need: NEED, timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.bellMat.dispose();
    this.ring?.remove(); this.ring = null;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).shoreLastFerry;
  }
}
