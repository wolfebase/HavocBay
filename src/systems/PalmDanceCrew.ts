/**
 * S4272 - Palm Dance Crew, the Beat Hit rebuild.
 * The beat is the hit: a dancer only hits while the beat drops, so you
 * dance on the drop and never on the off-beat. One offer starts a 150 s
 * set for PAY.petty. A tap on the drop is clean; a tap off the drop
 * costs 10 s off the floor. Six clean hits bank PAY.job. The beat lamp
 * drops on the beat and the front strip pulses on one unique emissive
 * material. At rest only the coral CREW neon, the merged stucco front
 * and one ring (<= 3 m) show.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 340.5, CZ = 300;
const SET_DUR = 150;
const NEAR = 300;
const BEAT = 0.5; // 120 BPM: one drop every half second
const ON_BEAT = 0.12; // seconds either side of a drop that still counts
const N_DANCERS = 8;
const CORAL = 0xff6a5a, TURQ = 0x2fd8ff;
const STUCCO = 0xe8dcc0, SAND = 0xd9c9a3, DARK = 0x23262e;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class PalmDanceCrew implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring = inst.add('ring', { x: CX - 1.5, y: 0.05, z: CZ, scale: 3, color: 0x8a8fa0, owner: this.group });
  private folk: Crowd;
  private beatMat = mats.unique({ color: 0x111111, emissive: CORAL, emissiveIntensity: 0.8 });
  private beatLamp: THREE.Mesh;
  private frontGeo: THREE.BufferGeometry | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ff6a5a', size: 9 };
  private live = false;
  private setStart = 0;
  private hits = 0;
  private offbeats = 0;
  private lockedUntil = 0;
  private lastDrop = -1; // beat index already sounded / lit
  private disposed = false;
  private onDeath = () => { if (!this.disposed && this.live) this.endSet(); };

  constructor(private game: Game) {
    (game as any).palmDanceCrew = this;
    this.group.name = 'palm-dance-crew';
    this.group.add(this.liveGroup);
    this.buildFront();
    this.buildProps();
    this.folk = crowd('casual', N_DANCERS, { owner: this.liveGroup, act: 'dance', still: () => true });
    for (let i = 0; i < N_DANCERS; i++) {
      this.folk.setAt(i, 339.4, 0.18, CZ - 3.5 + i * 1.0, -Math.PI / 2);
      this.folk.setVisible(i, false);
    }
    this.beatLamp = new THREE.Mesh(new THREE.SphereGeometry(0.28, 14, 10), this.beatMat);
    this.beatLamp.position.set(339.2, 2.6, CZ);
    this.beatLamp.castShadow = false;
    this.group.add(this.beatLamp);
    this.liveGroup.visible = false;
    game.gfx.scene.add(this.group);
    this.spawnCar();
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb0a3;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less: the beat still drops */ }
    game.bus.on('playerDied', this.onDeath);
  }

  // Stucco dance front (wall, trim, deck), one stage rail and the sound
  // boxes, all in one merged mesh with vertex colours (one material).
  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      const t = g.toNonIndexed(); t.translate(x, y, z); parts.push(tint(t, hex));
    };
    const wallX = 342.8;
    add(new THREE.BoxGeometry(0.55, 3.3, 12), wallX, 1.65, CZ, STUCCO);
    add(new THREE.BoxGeometry(0.62, 0.35, 12), wallX, 3.42, CZ, CORAL);
    add(new THREE.BoxGeometry(0.12, 0.18, 12), wallX - 0.32, 2.7, CZ, CORAL); // coral CREW band
    add(new THREE.BoxGeometry(0.12, 0.18, 12), wallX - 0.32, 1.0, CZ, TURQ); // turquoise base band
    add(new THREE.BoxGeometry(3.2, 0.18, 9), 340.3, 0.09, CZ, SAND); // stage deck
    add(new THREE.BoxGeometry(3.3, 0.06, 9.1), 340.3, 0.02, CZ, DARK);
    // Stage rail across the front of the deck (west edge).
    for (const dz of [-4, -2, 0, 2, 4]) add(new THREE.BoxGeometry(0.12, 1.0, 0.12), 338.75, 0.5, CZ + dz, DARK);
    add(new THREE.BoxGeometry(0.12, 0.1, 8.4), 338.75, 1.0, CZ, CORAL);
    add(new THREE.BoxGeometry(0.1, 0.08, 8.4), 338.75, 0.55, CZ, TURQ);
    // Beat lamp post in the middle of the rail.
    add(new THREE.CylinderGeometry(0.05, 0.05, 2.6, 8), 339.2, 1.3, CZ, DARK);
    // Sound boxes flanking the front, stacked pairs.
    for (const dz of [-5.2, 5.2]) {
      add(new THREE.BoxGeometry(1.0, 1.5, 1.0), 341.6, 0.75, CZ + dz, DARK);
      add(new THREE.BoxGeometry(1.0, 1.5, 1.0), 341.6, 2.25, CZ + dz, 0x2e333d);
      add(new THREE.BoxGeometry(0.06, 0.9, 0.9), 341.08, 0.75, CZ + dz, 0x0d0f14);
      add(new THREE.BoxGeometry(0.06, 0.9, 0.9), 341.08, 2.25, CZ + dz, 0x0d0f14);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.frontGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildProps() {
    // Rest sign: coral CREW neon on the west face of the front wall.
    props.add(this.group, 'neon', { x: 342.45, y: 2.2, z: CZ, rotY: -Math.PI / 2, text: 'CREW', color: CORAL });
    // Live-only dressing, hidden until a set starts.
    props.add(this.liveGroup, 'stall', { x: 344.5, z: 294.6, rotY: -Math.PI / 2, text: 'SOUND', color: TURQ });
    props.add(this.liveGroup, 'floodlight', { x: 344.6, z: 305.4, rotY: Math.PI, color: CORAL });
    props.add(this.liveGroup, 'lamp', { x: 343.8, z: 297.2, color: TURQ });
    props.add(this.liveGroup, 'cones', { x: 338.4, z: 306.6, rotY: Math.PI / 2, color: CORAL });
    props.add(this.liveGroup, 'barrier', { x: 338.4, z: 293.4, rotY: Math.PI / 2, color: CORAL });
  }

  start() { if (!this.live && !this.disposed) this.beginSet(); }
  stop() { if (this.live) this.endSet(); }
  busy() { return this.live; }

  private startOffer() {
    if (!charge(this.game, PAY.petty, 'palm dance set')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.beginSet();
  }

  private beginSet() {
    this.live = true;
    this.setStart = this.game.time;
    this.hits = 0; this.offbeats = 0;
    this.lockedUntil = 0; this.lastDrop = -1;
    this.liveGroup.visible = true;
    for (let i = 0; i < N_DANCERS; i++) {
      this.folk.setAt(i, 339.4, 0.18, CZ - 3.5 + i * 1.0, -Math.PI / 2);
      this.folk.setVisible(i, true);
      this.folk.act(i, 'dance');
    }
    this.ring.setColor(CORAL);
    this.game.hud.toast('DANCE SET', 'Hit only on the drop - off-beat costs 10 seconds');
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(337.6, 0.9, 308), 0, CORAL);
      v.input.handbrake = true;
      this.car = v;
    } catch { /* no car: the dance still runs */ }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  private endSet() {
    this.live = false;
    this.liveGroup.visible = false;
    for (let i = 0; i < N_DANCERS; i++) this.folk.setVisible(i, false);
    this.beatLamp.position.y = 2.6;
    this.beatMat.emissiveIntensity = 0.8;
    this.ring.setColor(0x8a8fa0);
    this.setHud('');
  }

  private beatPhase(): number { return (this.game.time - this.setStart) / BEAT; }

  private onDrop(): boolean {
    const ph = this.beatPhase();
    return Math.abs(ph - Math.round(ph)) * BEAT <= ON_BEAT;
  }

  private attemptHit() {
    if (!this.live || this.disposed || this.game.time < this.lockedUntil) return;
    if (this.onDrop()) {
      this.hits++;
      this.beatMat.emissiveIntensity = 3.2;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      if (this.hits >= 6) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'palm dance six clean hits' });
        this.game.hud.toast(this.offbeats === 0 ? 'SET BANKED - CLEAN!' : 'SET BANKED', `6 hits - +${PAY.job} dollars`);
        this.endSet();
      } else {
        this.game.hud.toast('ON THE DROP!', `${this.hits}/6 clean hits`);
      }
    } else {
      // Off the beat: 10 seconds off the floor.
      this.offbeats++;
      this.lockedUntil = this.game.time + 10;
      this.beatMat.emissiveIntensity = 0.4;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('OFF-BEAT!', '10 seconds off the floor');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.live && this.game.time - this.setStart >= SET_DUR) { this.endSet(); return; }
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    if (!this.live) {
      this.spawnCar();
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'palm-dance-crew', x: CX, y: 1, z: CZ, r: 6, priority: 4,
          label: `Start a dance set - ${PAY.petty} dollars`,
          act: () => this.startOffer(),
        });
      }
      return;
    }
    void dt;
    const ph = this.beatPhase();
    const drop = Math.round(ph);
    const frac = ph - drop; // 0 at the drop, rises through the beat
    const onBeat = Math.abs(frac) * BEAT <= ON_BEAT;
    // Beat lamp drops on the beat, then rises; the same unique material
    // pulses the front strip. Dancers groove on the same phase.
    this.beatLamp.position.y = 2.6 + 0.7 * Math.min(1, Math.max(0, frac) / 0.35);
    this.beatMat.emissiveIntensity = Math.max(0.8, 3.2 - Math.max(0, frac) * 6);
    for (let i = 0; i < N_DANCERS; i++) this.folk.beat(i, ph);
    if (drop !== this.lastDrop) {
      this.lastDrop = drop;
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.18 });
    }
    const left = Math.max(0, Math.ceil(SET_DUR - (this.game.time - this.setStart)));
    const locked = this.game.time < this.lockedUntil;
    if (locked) this.setHud(`OFF-BEAT - ${Math.ceil(this.lockedUntil - this.game.time)}s off the floor - ${this.hits}/6`);
    else this.setHud(onBeat ? `HIT NOW! - ${this.hits}/6 hits - ${left}s` : `WAIT FOR THE DROP - ${this.hits}/6 - ${left}s`);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36 && !locked) {
      (this.game as any).interact?.offer({
        id: 'palm-dance-hit', x: CX, y: 1, z: CZ, r: 6, priority: 4,
        label: onBeat ? `HIT THE DROP! - ${this.hits}/6` : `Hit - ${this.hits}/6 (off-beat costs 10s)`,
        act: () => this.attemptHit(),
      });
    }
  }

  debug() {
    return {
      active: this.live,
      visible: this.group.visible,
      hits: this.hits,
      offbeats: this.offbeats,
      onDrop: this.live ? this.onDrop() : false,
      setLeft: this.live ? Math.max(0, Math.round(SET_DUR - (this.game.time - this.setStart))) : 0,
      dancers: N_DANCERS,
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.removeCar();
    this.folk.dispose();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.beatLamp.geometry.dispose();
    this.frontGeo?.dispose();
    this.beatMat.dispose();
    this.hud?.remove();
    delete (this.game as any).palmDanceCrew;
  }
}
