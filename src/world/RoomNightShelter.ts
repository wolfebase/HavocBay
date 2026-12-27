/**
 * S3839 - Neon Strip Night Shelter, the ladle rebuild.
 * A warm shelter front at block centre (287, 123), facing west towards the show
 * spot. The ladle is the clock: it swings over one soup pot on its own round, and
 * a bunk only warms while it swings. Start a 120-second intake for PAY.petty at
 * the door, hold to work 1 s to seat a guest on the swing - a still-ladle seat
 * costs 10 seconds. Six seated guests pay PAY.job.
 * At rest: only the pink SHELTER sign, one ring of 3 m and one parked car.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props, chamferBox } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 287, CZ = 123;
const FRONT = CX - 6.5; // west face, towards the show spot at x = 275
const DOOR = { x: FRONT - 1.2, y: 1, z: CZ };
const POT = { x: FRONT - 2.7, z: CZ };
const INTAKE = 120, SWING_EVERY = 12, SWING_WINDOW = 3.5, GUESTS = 6, REST_SWING = 25;
const PINK = 0xff4fa3, WARM = 0xffc23e, CREAM = 0xf2e3c4, SAND = 0xe8d49a, DARK = 0x24313a, WOOD = 0x8a5a34, STEEL = 0x6b7885;

export class RoomNightShelter implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private seats: InstHandle[] = [];
  private ladleMat = mats.unique({ color: 0x4a3018, emissive: 0xff8ab8, emissiveIntensity: 0.8, roughness: 0.45, metalness: 0.7 });
  private ladlePivot = new THREE.Group();
  private ladleGeo: THREE.BufferGeometry[] = [];
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private left = 0; private seated = 0; private clean = 0;
  private swingIn = 8; private window = 0; private swingT = 99;
  private potPos = new THREE.Vector3(POT.x, 1.5, POT.z);

  constructor(private game: Game) {
    (game as any).nightShelter = this;
    this.group.name = 'night-shelter';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: DOOR.x, y: 0.06, z: DOOR.z, scale: 3, color: PINK, owner: this.group });
    for (let i = 0; i < GUESTS; i++) {
      const h = inst.add('disc', { x: FRONT - 0.9, y: 0.07, z: CZ - 6 + i * 2.4, scale: 1.1, color: WARM, owner: this.group });
      h.setVisible(false);
      this.seats.push(h);
    }
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'hatchback';
    try { this.car = game.spawnVehicle(kind, new THREE.Vector3(274.5, 0.9, 131.5), Math.PI / 2, PINK); this.car.input.handbrake = true; } catch { this.car = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private tint(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
    const g = geo.index ? geo.toNonIndexed() : geo;
    g.deleteAttribute('uv'); // Match the vertex-coloured chamfered facade.
    if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
    g.translate(x, y, z);
    const c = new THREE.Color(hex), n = g.attributes.position.count, arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g;
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(this.tint(chamferBox(0.6, 4.6, 22, 0.05), CREAM, FRONT, 2.3, CZ)); // warm shelter front
    parts.push(this.tint(new THREE.BoxGeometry(1.9, 0.35, 22.8), PINK, FRONT, 4.85, CZ)); // roof slab + pink fascia
    parts.push(this.tint(new THREE.BoxGeometry(1.9, 0.14, 22.8), WARM, FRONT, 4.62, CZ)); // warm trim under roof
    parts.push(this.tint(new THREE.BoxGeometry(6, 4.6, 0.6), CREAM, CX, 2.3, CZ - 11)); // side returns
    parts.push(this.tint(new THREE.BoxGeometry(6, 4.6, 0.6), CREAM, CX, 2.3, CZ + 11));
    parts.push(this.tint(new THREE.BoxGeometry(4, 0.08, 9), SAND, FRONT - 1.6, 0.05, CZ)); // apron
    parts.push(this.tint(new THREE.BoxGeometry(0.12, 2.5, 1.5), DARK, FRONT - 0.36, 1.25, CZ)); // door
    parts.push(this.tint(new THREE.BoxGeometry(0.16, 0.16, 1.9), PINK, FRONT - 0.36, 2.62, CZ)); // door lintel
    parts.push(this.tint(new THREE.BoxGeometry(1.2, 0.9, 3.0), WOOD, FRONT - 0.7, 0.45, CZ - 4.5)); // intake counter
    for (const dz of [-5.5, 5.5]) {
      parts.push(this.tint(new THREE.BoxGeometry(0.1, 1.6, 2.2), WARM, FRONT - 0.36, 2.3, CZ + dz)); // warm windows
      parts.push(this.tint(new THREE.BoxGeometry(0.14, 0.14, 2.5), PINK, FRONT - 0.36, 3.18, CZ + dz));
    }
    // stove, pot and ladle frame, all in front of the door
    parts.push(this.tint(new THREE.BoxGeometry(2.2, 0.9, 2.2), STEEL, POT.x, 0.45, POT.z));
    parts.push(this.tint(new THREE.BoxGeometry(2.4, 0.08, 2.4), PINK, POT.x, 0.93, POT.z));
    parts.push(this.tint(new THREE.CylinderGeometry(0.55, 0.45, 0.55, 12), DARK, POT.x, 1.2, POT.z));
    parts.push(this.tint(new THREE.BoxGeometry(0.22, 2.3, 0.22), STEEL, POT.x, 1.55, POT.z - 1.2));
    parts.push(this.tint(new THREE.BoxGeometry(0.22, 2.3, 0.22), STEEL, POT.x, 1.55, POT.z + 1.2));
    parts.push(this.tint(new THREE.BoxGeometry(0.24, 0.24, 3.0), PINK, POT.x, 2.75, POT.z));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // ladle + soup + door lamp: one unique emissive material for all three
    this.ladlePivot.position.set(POT.x, 2.75, POT.z);
    const handle = new THREE.CylinderGeometry(0.045, 0.045, 1.6, 8);
    const bowl = new THREE.CylinderGeometry(0.22, 0.16, 0.22, 10);
    const h = new THREE.Mesh(handle, this.ladleMat); h.position.y = -0.8;
    const b = new THREE.Mesh(bowl, this.ladleMat); b.position.y = -1.68;
    this.ladleGeo.push(handle, bowl);
    this.ladlePivot.add(h, b);
    this.group.add(this.ladlePivot);
    const soup = new THREE.Mesh(new THREE.CircleGeometry(0.48, 12).rotateX(-Math.PI / 2), this.ladleMat);
    soup.position.set(POT.x, 1.49, POT.z); this.ladleGeo.push(soup.geometry);
    this.group.add(soup);
    const globe = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), this.ladleMat);
    globe.position.set(FRONT - 0.55, 2.55, CZ + 1.15); this.ladleGeo.push(globe.geometry);
    this.group.add(globe);
    // PropKit dressing (6 props, allowed kinds only)
    props.add(this.group, 'neon', { x: FRONT - 0.5, y: 3.9, z: CZ, rotY: -Math.PI / 2, text: 'SHELTER', color: PINK });
    props.add(this.group, 'lamp', { x: FRONT - 2.2, z: CZ - 4.6, color: WARM });
    props.add(this.group, 'floodlight', { x: FRONT - 2.2, z: CZ + 4.6, rotY: -Math.PI / 2, color: PINK });
    props.add(this.group, 'stall', { x: FRONT - 1.6, z: CZ + 8.6, rotY: -Math.PI / 2, text: 'SOUP', color: PINK });
    props.add(this.group, 'barrier', { x: FRONT - 2.4, z: CZ - 8.2, rotY: Math.PI / 2, color: PINK });
    props.add(this.group, 'cones', { x: FRONT - 2.4, z: CZ + 8.2, color: PINK });
  }

  private swing() {
    this.swingT = 0; this.window = SWING_WINDOW;
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.5, position: this.potPos });
  }

  private startIntake() {
    if (this.running) return;
    if (!charge(this.game, PAY.petty, 'night shelter intake')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.running = true; this.left = INTAKE; this.seated = 0; this.clean = 0;
    this.swingIn = SWING_EVERY; this.swing(); // opening swing: first guest can seat at once
    this.game.bus.emit('mission', { kind: 'start', id: 'night-shelter-ladle', text: 'Seat 6 guests on the ladle swing' });
    this.game.hud.toast('LADLE INTAKE', `Seat 6 on the swing - ${INTAKE} seconds`);
  }

  private finish(paid: boolean) {
    this.running = false; this.window = 0;
    for (const s of this.seats) s.setVisible(false);
    if (paid) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'night shelter ladle intake' });
      this.game.bus.emit('toast', { big: 'INTAKE BANKED', small: `+${PAY.job} dollars` });
      this.game.bus.emit('mission', { kind: 'pass', id: 'night-shelter-ladle' });
    } else {
      this.game.hud.toast('THE LADLE STOPS', 'Not all six guests seated');
      this.game.bus.emit('mission', { kind: 'fail', id: 'night-shelter-ladle' });
    }
    this.setHud('');
  }

  private seat() {
    if (!this.running || this.seated >= GUESTS) return;
    this.seated++;
    if (this.window > 0) {
      this.clean++; this.window = 0; // one warm seat per swing
      this.seats[this.seated - 1]?.setVisible(true);
      this.game.hud.toast(`GUEST ${this.seated} ON THE SWING`, this.seated < GUESTS ? 'Wait for the next swing' : 'Intake complete');
    } else {
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('STILL LADLE', `Guest ${this.seated} seated - 10 seconds lost`);
    }
    if (this.seated >= GUESTS) this.finish(true);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.running; }
  debug() { return { active: this.running, visible: this.group.visible, x: CX, z: CZ, seated: this.seated, clean: this.clean, left: Math.ceil(this.left), onSwing: this.window > 0 }; }

  update(dt: number) {
    const p = this.game.player.position;
    const dx = p.x - DOOR.x, dz = p.z - DOOR.z;
    if (dx * dx + dz * dz > 300 * 300) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    // ladle swing + lamp glow, one material
    if (this.swingT < 3) this.swingT += d;
    const env = Math.exp(-this.swingT * 1.4);
    this.ladlePivot.rotation.z = Math.sin(this.swingT * 9) * 0.38 * env;
    this.ladleMat.emissiveIntensity = this.window > 0 ? 2.4 : 0.6 + this.game.gfx.night * 0.5 + env * 1.2;
    this.swingIn -= d;
    if (this.swingIn <= 0) { this.swingIn = this.running ? SWING_EVERY : REST_SWING; this.swing(); }
    if (this.window > 0) this.window -= d;
    if (this.running) {
      this.left -= d;
      if (this.left <= 0) { this.finish(false); return; }
      this.setHud(`SHELTER ${this.seated}/${GUESTS} on swing ${this.clean} - ${Math.ceil(this.left)}s - ${this.window > 0 ? 'ON THE SWING' : `ladle in ${Math.ceil(this.swingIn)}s`}`);
    } else if (dx * dx + dz * dz < 64) {
      this.setHud('Night Shelter - start the ladle intake at the door');
    } else this.setHud('');
    // one offer at the door: start, or hold 1 s to seat on the swing
    if (!this.game.player.vehicle && !this.game.dead && dx * dx + dz * dz < 36) {
      (this.game as any).interact?.offer({
        id: 'night-shelter-door', x: DOOR.x, y: DOOR.y, z: DOOR.z, r: 4, priority: 3,
        label: this.running ? `Seat guest ${this.seated + 1} of ${GUESTS} - ${this.window > 0 ? 'ON THE SWING' : 'still ladle - 10s'}` : `Start the ladle intake - ${PAY.petty} dollars`,
        hold: this.running ? 1 : undefined,
        act: () => (this.running ? this.seat() : this.startIntake()),
      });
    }
  }

  dispose() {
    this.disposed = true;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.ring.remove();
    for (const s of this.seats) s.remove();
    this.seats.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.ladleGeo.includes(m.geometry)) m.geometry.dispose(); });
    this.ladleGeo.forEach((g) => g.dispose());
    this.ladleMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).nightShelter;
  }
}
