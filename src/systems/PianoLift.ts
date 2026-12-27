import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 94, CZ = 41; // pavement east of street x = 82, ground y 0, flat
const NEAR = 300;
const RUN_TIME = 120, NEED = 6, LEVEL = 6, PENALTY = 10;
const PX = 95.8; // piano / landing-rail x
const _c = new THREE.Color();

type Part = [number, number, number, number, number, number, number]; // w h d x y z color

function tinted(parts: Part[]): THREE.BufferGeometry | null {
  const geos: THREE.BufferGeometry[] = [];
  for (const [w, h, d, x, y, z, col] of parts) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    g.translate(x, y, z);
    const n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    _c.set(col);
    for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    geos.push(g);
  }
  const merged = mergeGeometries(geos, false);
  geos.forEach((g) => g.dispose());
  return merged;
}

export class PianoLift implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private disposed = false;
  private running = false;
  private timeLeft = RUN_TIME;
  private lands = 0;
  private tilt = 0; private tiltV = 0; private gustT = 4;
  private pivot: THREE.Group | null = null;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private ring: InstHandle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private runProps: THREE.Object3D[] = [];
  private car: Vehicle | null = null;
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).pianoLift = this;
    this.group.name = 'piano-lift';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    this.registerPhoneApp();
    this.applyRestProps();
  }

  busy(): boolean { return this.running; }
  stop() { if (this.running) this.end(false); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private registerPhoneApp() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'piano-lift', name: 'PIANO LIFT', glyph: 'P', bg: '#1e6f5c',
      rows: () => [
        { t: 'Grand Piano on the Lift', s: this.running ? `${this.lands}/${NEED} level lands - ${Math.ceil(Math.max(0, this.timeLeft))}s left` : `Land 6 level pianos to bank ${PAY.job} dollars`, c: '#ffd23f' },
        { t: this.running ? 'End the lift' : 'Start the lift', s: this.running ? 'Stop working' : `Entry ${PAY.petty} dollars`, act: () => { if (this.running) this.stop(); else this.start(); } },
      ],
    });
  }

  private applyRestProps() {
    for (const o of this.runProps) o.visible = this.running;
  }

  private build() {
    // Six PropKit props only: PIANO neon (always), the rest only while a lift runs.
    props.add(this.group, 'neon', { x: 92.0, y: 4.95, z: CZ, rotY: -Math.PI / 2, text: 'PIANO', color: 0xffd23f });
    this.runProps.push(props.add(this.group, 'lamp', { x: 92.4, z: CZ + 4.6, color: 0xffd23f }));
    this.runProps.push(props.add(this.group, 'floodlight', { x: 92.4, z: CZ - 4.6, rotY: -Math.PI / 2, color: 0xffd23f }));
    this.runProps.push(props.add(this.group, 'cones', { x: 95.5, z: CZ + 4.8, rotY: Math.PI / 2, color: 0xff8c1a }));
    this.runProps.push(props.add(this.group, 'crates', { x: 95.2, z: CZ - 4.4, rotY: -0.3, color: 0x1e6f5c }));
    this.runProps.push(props.add(this.group, 'barrier', { x: 94.8, z: CZ + 3.8, rotY: Math.PI / 2, color: 0xffd23f }));

    // One merged mesh: stone lift front, lift arm, landing rail, deck and lamp housing.
    // Stone 0x9a958a Crown Heights, green 0x1e6f5c, gold 0xffc23f. Front faces the street (-x).
    const lift = tinted([
      [3.2, 0.3, 9.6, 93.5, 0.15, CZ, 0x8a8578],          // stone base slab
      [1.1, 4.6, 1.1, 92.6, 2.3, CZ - 3.4, 0x9a958a],    // stone piers
      [1.1, 4.6, 1.1, 92.6, 2.3, CZ + 3.4, 0x9a958a],
      [1.2, 0.7, 8.4, 92.6, 4.95, CZ, 0x7f7a6e],         // top beam
      [0.14, 0.14, 8.0, 92.02, 5.18, CZ, 0xffc23f],      // gold trim
      [0.14, 0.14, 8.0, 92.02, 4.72, CZ, 0xffc23f],
      [0.12, 1.2, 7.0, 92.02, 3.9, CZ, 0x1e6f5c],        // green fascia behind the neon
      [0.12, 0.1, 7.0, 92.02, 3.26, CZ, 0xffc23f],
      [3.6, 0.28, 0.28, 94.4, 4.62, CZ, 0x1e6f5c],       // lift arm, beam to mast
      [0.3, 3.4, 0.3, PX, 1.7, CZ, 0x6b7280],            // mast over the landing rail
      [0.08, 1.5, 0.08, PX, 3.5, CZ, 0x3a3f46],         // cable
      [0.3, 0.3, 3.4, PX, 1.02, CZ, 0x9aa2ab],           // landing-rail head
      [3.0, 0.14, 3.4, PX, 0.82, CZ, 0x9aa2ab],          // deck
      [0.12, 0.12, 3.4, PX - 1.45, 1.0, CZ, 0xffc23f],   // gold rails
      [0.12, 0.12, 3.4, PX + 1.45, 1.0, CZ, 0xffc23f],
      [0.18, 0.8, 0.18, PX - 1.35, 0.4, CZ - 1.55, 0x7d8590], [0.18, 0.8, 0.18, PX + 1.35, 0.4, CZ - 1.55, 0x7d8590],
      [0.18, 0.8, 0.18, PX - 1.35, 0.4, CZ + 1.55, 0x7d8590], [0.18, 0.8, 0.18, PX + 1.35, 0.4, CZ + 1.55, 0x7d8590],
      [0.7, 1.1, 0.7, 91.9, 0.85, CZ - 4.6, 0x4a4f57],   // counterweight
      [0.25, 0.25, 0.5, 92.0, 3.9, CZ - 1.4, 0x23232b],  // front lamp housing
    ]);
    if (lift) {
      this.myGeos.push(lift);
      const m = new THREE.Mesh(lift, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 }));
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    }

    // Front lamp: one unique emissive material, pulsed in update().
    this.lampMat = mats.unique({ color: 0x443300, emissive: 0xffb833, emissiveIntensity: 1.4 });
    const orbGeo = new THREE.SphereGeometry(0.15, 10, 8);
    this.myGeos.push(orbGeo);
    const orb = new THREE.Mesh(orbGeo, this.lampMat);
    orb.position.set(91.8, 3.9, CZ - 1.4); orb.castShadow = false;
    this.group.add(orb);

    // Grand piano: black gloss rim, ivory keys, brass trim - one vertex-colour mesh in pivot-local space.
    this.pivot = new THREE.Group();
    this.pivot.position.set(PX, 0.95, CZ);
    const piano = tinted([
      [1.5, 0.7, 2.2, 0, 0.55, 0.35, 0x101014],
      [1.5, 0.08, 2.2, 0, 0.94, 0.35, 0x23232b],
      [1.32, 0.62, 0.7, 0, 0.5, 1.55, 0x141419],
      [1.1, 0.55, 0.45, 0, 0.46, 2.15, 0x101014],
      [1.5, 0.34, 0.55, 0, 0.42, -1.35, 0x1a1a20],
      [1.34, 0.05, 0.34, 0, 0.61, -1.35, 0xf5f2e8],
      [0.06, 0.3, 0.3, 0, 0.85, -0.4, 0x23232b],
      [0.9, 0.42, 0.32, 0, 0.78, -1.35, 0x1e5a43],
      [0.9, 0.06, 0.5, 0, 0.62, -1.1, 0x17503b],
      [0.09, 0.42, 0.09, -0.6, 0.21, -1.1, 0xc9972e], [0.09, 0.42, 0.09, 0.6, 0.21, -1.1, 0xc9972e],
      [0.09, 0.42, 0.09, -0.6, 0.21, 1.6, 0xc9972e], [0.09, 0.42, 0.09, 0.6, 0.21, 1.6, 0xc9972e],
      [0.5, 0.04, 0.18, 0, 0.99, 0.35, 0xffc23f],
    ]);
    if (piano) {
      this.myGeos.push(piano);
      const m = new THREE.Mesh(piano, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 }));
      m.castShadow = false;
      this.pivot.add(m);
    }
    this.group.add(this.pivot);

    // One real parked car in the kerb bay east of street x = 82.
    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(88.6, 0.9, CZ + 8.5), 0, 0x1e6f5c);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private start() {
    if (this.running || this.disposed || this.game.player?.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'piano lift entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the lift`);
      return;
    }
    this.running = true; this.timeLeft = RUN_TIME; this.lands = 0;
    this.tilt = 0; this.tiltV = 14; this.gustT = 4; // kick it over: first land waits for the steady
    this.applyRestProps();
    this.game.bus.emit('mission', { kind: 'start', id: 'piano-lift', text: `Land 6 level pianos - ${PAY.job} dollars` });
    this.game.hud.toast('PIANO LIFT', `6 level lands pay ${PAY.job} dollars`);
  }

  private end(win: boolean) {
    if (!this.running) return;
    this.running = false;
    this.applyRestProps();
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'piano lift banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'piano-lift', text: `Lift banked - +${PAY.job} dollars` });
      this.game.hud.toast('LIFT BANKED', `+${PAY.job} dollars - the piano rests`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'piano-lift' });
      this.game.hud.toast('LIFT OVER', `${this.lands}/${NEED} level lands`);
    }
    this.setHud('');
  }

  private land() {
    if (!this.running) return;
    const a = Math.abs(this.tilt);
    if (a <= LEVEL) {
      this.lands++;
      this.tiltV *= 0.3; this.tilt *= 0.4;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      this.game.hud.toast(`LEVEL LAND ${this.lands}/${NEED}`, this.lands >= NEED ? 'The piano rests - banking' : 'Wait for the next steady');
      if (this.lands >= NEED) this.end(true);
    } else {
      this.timeLeft -= PENALTY;
      this.tiltV += (this.tilt >= 0 ? 1 : -1) * 12;
      this.game.hud.toast('TILTED LAND', `${Math.round(a)} degrees - ${PENALTY} seconds`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.timeLeft <= 0) this.end(false);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const level = Math.abs(this.tilt) <= LEVEL;

    // Balance (G2): spring back, drag, gusts kick it wild - level windows come and go.
    if (this.running) {
      this.gustT -= d;
      if (this.gustT <= 0) { this.gustT = 3.5 + Math.random() * 3; this.tiltV += (Math.random() < 0.5 ? -1 : 1) * (5 + Math.random() * 6); }
      this.tiltV += (-this.tilt * 3.4 - this.tiltV * 0.45) * d;
    } else {
      this.tiltV += (-this.tilt * 2.2 - this.tiltV * 1.2 + Math.sin(this.game.time * 0.7) * 0.6) * d;
    }
    this.tilt += this.tiltV * d;
    if (this.pivot) {
      this.pivot.rotation.z = THREE.MathUtils.degToRad(this.tilt);
      this.pivot.rotation.x = THREE.MathUtils.degToRad(this.tilt * 0.3);
    }
    if (this.lampMat) {
      this.lampMat.emissiveIntensity = this.running && level
        ? 2.2 + Math.sin(this.game.time * 8) * 1.2
        : 1.1 + Math.sin(this.game.time * 2.2) * 0.45;
    }

    this.game.frameBlips.push(this.blip);
    const p = this.game.player?.position;
    if (!p) { this.setHud(''); return; }
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.end(false); return; }
      this.setHud(`PIANO LIFT ${this.lands}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${level ? 'LEVEL - LAND NOW' : `tilt ${Math.round(Math.abs(this.tilt))} deg`}`);
      if (nearPlayer && onFoot) {
        (this.game as any).interact?.offer({
          id: 'piano-lift-land', x: CX, y: 1, z: CZ, r: 6, priority: 4,
          label: level ? `Land the piano - level, ${this.lands + 1}/${NEED}` : `Land the piano - tilted, -${PENALTY} seconds`,
          act: () => this.land(),
        });
        (this.game as any).interact?.offer({
          id: 'piano-lift-stop', x: CX, y: 1, z: CZ, r: 6, priority: 2,
          label: 'End the lift', act: () => this.stop(),
        });
      }
      return;
    }

    if (nearPlayer && onFoot) {
      (this.game as any).interact?.offer({
        id: 'piano-lift', x: CX, y: 1, z: CZ, r: 6, priority: 3,
        label: `Start the piano lift - ${PAY.petty} dollars, ${PAY.job} to bank`,
        act: () => this.start(),
      });
      this.setHud(`PIANO LIFT - wait for level, then land`);
    } else this.setHud('');
  }

  debug() {
    return { active: this.running, visible: this.group.visible, lands: this.lands, timeLeft: Math.round(Math.max(0, this.timeLeft)), tilt: Math.round(Math.abs(this.tilt)) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.ring?.remove(); this.ring = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.lampMat?.dispose(); this.lampMat = null;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).pianoLift;
  }
}
