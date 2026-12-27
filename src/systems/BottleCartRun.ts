import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS } from '../entities/Vehicle';

// Bottle Cart Run (S4005 lean rebuild): the lean is the sorter - a bottle only
// rolls while the cart leans into the kerb slope, so you catch on the lean, not
// on a bottle list. One pink cart front, six bottles in one merged mesh, one
// parked car at the kerb (x = 246 road, pavement east at x = 260, z = -12).
// Lean Catch: one offer starts a 120 s run; a tap while leaning catches a
// bottle for PAY.petty, a tap while level costs 10 s, 6 catches pay PAY.job.
const CX = 260, CZ = -12;
const NEAR = 300, RUN_S = 120, NEED = 6, LEAN_MIN = 0.35, LEAN_MAX = 0.62;

const _col = new THREE.Color();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _m = new THREE.Matrix4();

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _col.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _col.r; arr[i * 3 + 1] = _col.g; arr[i * 3 + 2] = _col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

function merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
  parts.forEach((p) => p.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false; mesh.receiveShadow = true;
  return mesh;
}

export class BottleCartRun implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private dress = new THREE.Group();
  private cart = new THREE.Group();
  private bottles: THREE.Mesh | null = null;
  private lampMat!: THREE.MeshStandardMaterial;
  private ring: InstHandle;
  private car: Vehicle | null = null;
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private catches = 0;
  private phase = 0;
  private roll = 0;
  private elapsed = 0;
  private lean = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff4fa8', size: 8 };

  constructor(private game: Game) {
    (game as any).bottleCartRun = this;
    this.group.name = 'bottle-cart-run';
    this.group.userData.noBatch = true;
    this.dress.name = 'bottle-cart-dress';
    this.dress.visible = false;
    this.group.add(this.dress);
    game.gfx.scene.add(this.group);

    // At rest: only the CART neon sign and one ring (scale 2.5 m).
    props.add(this.group, 'neon', { x: 262, y: 3.6, z: -16.5, rotY: -Math.PI / 2, text: 'CART', color: 0xff4fa8 });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xff4fa8, owner: this.group });

    // Dressing shown only while a run is live (5 props + the rest neon).
    props.add(this.dress, 'lamp', { x: 264, z: -12.5, color: 0x35e0ff });
    props.add(this.dress, 'floodlight', { x: 265, z: -18.5, rotY: -Math.PI / 2, color: 0x35e0ff });
    props.add(this.dress, 'sign', { x: 257.5, z: -13, rotY: -Math.PI / 2, text: 'BOTTLES', color: 0xff4fa8 });
    props.add(this.dress, 'barrier', { x: 264, z: -17.5, rotY: Math.PI / 2, color: 0x35e0ff });
    props.add(this.dress, 'cones', { x: 257.5, z: -12, rotY: Math.PI / 2, color: 0xff8a1e });

    this.buildCart();
    this.cart.visible = false;
    this.group.add(this.cart);

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down'); });
  }

  private buildCart() {
    this.cart.name = 'bottle-cart';
    this.cart.position.set(CX, 0, CZ);
    this.cart.rotation.y = -Math.PI / 2; // front (+z local) faces west, to the street
    const body = new THREE.Group();
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, rx = 0) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (rx) g.rotateX(rx);
      g.translate(x, y, z); parts.push(paint(g, hex));
    };
    box(1.15, 0.12, 1.8, 0, 0.5, 0, 0x8a5a3a);              // bed
    box(1.15, 0.55, 0.09, 0, 0.78, 0.86, 0xff4fa8);          // pink cart front
    box(1.15, 0.12, 0.09, 0, 1.08, 0.86, 0x35e0ff);          // cyan trim on the front
    box(1.15, 0.4, 0.08, 0, 0.72, -0.86, 0x6b4a2e);          // back rail
    box(0.08, 0.4, 1.8, -0.55, 0.72, 0, 0x6b4a2e);           // side rails
    box(0.08, 0.4, 1.8, 0.55, 0.72, 0, 0x6b4a2e);
    box(0.07, 1.05, 0.07, -0.42, 0.98, 1.05, 0x5a4226, -0.5); // handles
    box(0.07, 1.05, 0.07, 0.42, 0.98, 1.05, 0x5a4226, -0.5);
    box(0.9, 0.07, 0.07, 0, 1.45, 1.28, 0x5a4226);           // handle bar
    for (const sx of [-0.42, 0.42]) for (const sz of [-0.6, 0.6]) {
      const g = new THREE.CylinderGeometry(0.22, 0.22, 0.09, 12);
      g.rotateZ(Math.PI / 2); g.translate(sx, 0.22, sz); parts.push(paint(g, 0x1c1e22));
    }
    const mat = mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.15 });
    const cartMesh = merged(parts, mat);
    if (cartMesh) body.add(cartMesh);

    // Six bottles, one merged mesh, sharing the cart's vertex-colour material.
    const bparts: THREE.BufferGeometry[] = [];
    const shades = [0x2fbf71, 0x35e0ff, 0xffd23f, 0x2fbf71, 0xff4fa8, 0x35e0ff];
    for (let i = 0; i < NEED; i++) {
      const lx = (i % 3) * 0.34 - 0.34, lz = Math.floor(i / 3) * 0.55 - 0.28;
      const b = new THREE.CylinderGeometry(0.09, 0.11, 0.52, 10);
      b.translate(lx, 0.82, lz); bparts.push(paint(b, shades[i]));
      const neck = new THREE.CylinderGeometry(0.045, 0.07, 0.18, 8);
      neck.translate(lx, 1.16, lz); bparts.push(paint(neck, shades[i]));
      const cap = new THREE.CylinderGeometry(0.055, 0.055, 0.06, 8);
      cap.translate(lx, 1.27, lz); bparts.push(paint(cap, 0xf5f0e6));
    }
    const bottleMesh = merged(bparts, mat);
    if (bottleMesh) { bottleMesh.name = 'cart-bottles'; body.add(bottleMesh); this.bottles = bottleMesh; }

    // Front lamp: the one unique emissive material, pulsed in update().
    this.lampMat = mats.unique({ color: 0x201018, emissive: 0xffd23f, emissiveIntensity: 1 });
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.16, 0.08), this.lampMat);
    lamp.position.set(0, 0.92, 0.92);
    lamp.castShadow = false;
    body.add(lamp);
    this.cart.add(body);
  }

  private spawnCar() {
    if (this.car || typeof this.game.spawnVehicle !== 'function') return;
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(255.4, 0.9, CZ), 0, 0xff4fa8);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private dropCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  start() { this.startRun(); }
  stop() { if (this.active) this.end(false, 'Called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy(): boolean { return this.active; }

  private startRun() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.timeLeft = RUN_S;
    this.catches = 0;
    this.phase = 0;
    this.lean = 0;
    this.cart.visible = true;
    this.dress.visible = true;
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'bottle-cart-run', text: 'Lean Catch: catch only while the cart leans' });
    this.game.hud.toast('LEAN CATCH', `Catch on the lean - 6 catches pays ${PAY.job} dollars, level taps cost 10s`);
    this.playSfx('bong_001.ogg');
  }

  private catchBottle() {
    if (!this.active) return;
    if (Math.abs(this.lean) >= LEAN_MIN) {
      this.catches++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'bottle cart lean catch' });
      this.game.hud.toast('CAUGHT ON THE LEAN!', `${this.catches}/${NEED} - +${PAY.petty} dollars`);
      this.playSfx('confirmation_001.ogg');
      if (this.catches >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'bottle cart lean catch - six' });
        this.game.hud.toast('SIX ON THE LEAN!', `All 6 caught - +${PAY.job} dollars`);
        this.end(true, '');
      }
    } else {
      this.timeLeft -= 10;
      this.game.hud.toast('LEVEL - NO ROLL', 'A bottle only rolls while the cart leans -10s');
      this.playSfx('error_004.ogg');
      if (this.timeLeft <= 0) this.end(false, 'Ran out of time');
    }
  }

  private end(win: boolean, reason: string) {
    if (!this.active) return;
    this.active = false;
    this.lean = 0;
    this.cart.visible = false;
    this.cart.rotation.z = 0;
    this.dress.visible = false;
    if (this.bottles) { this.bottles.position.set(0, 0, 0); this.bottles.rotation.set(0, 0, 0); }
    this.dropCar();
    this.setHud('');
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'bottle-cart-run' });
    if (!win && reason) this.game.hud.toast('LEAN CATCH OVER', reason);
  }

  private near(r: number): boolean {
    const p = this.game.player.position;
    return (p.x - CX) * (p.x - CX) + (p.z - CZ) * (p.z - CZ) < r * r;
  }

  private playSfx(name: string) {
    try { (this.game as any).audio?.play?.(`/assets/audio/kenney-interface-sounds/${name}`, { volume: 0.5, position: _p.set(CX, 2, CZ) }); } catch { /* sound optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const nearCam = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = nearCam;
    if (!nearCam) return;
    this.elapsed += d;

    if (this.active) {
      this.phase += d * 1.8; // period ~3.5 s: leaning most of the cycle, level only briefly
      this.lean = Math.sin(this.phase) * LEAN_MAX;
      const leaning = Math.abs(this.lean) >= LEAN_MIN;
      if (leaning) this.roll += d * 6;
      this.cart.rotation.z = -this.lean * 0.5;
      if (this.bottles) {
        // Bottles roll downhill with the lean and shiver as they go.
        this.bottles.position.x = -this.lean * 0.38 + (leaning ? Math.sin(this.roll) * 0.05 : 0);
        this.bottles.rotation.z = this.lean * 0.45;
      }
      this.lampMat.emissiveIntensity = leaning ? 2.2 + Math.sin(this.elapsed * 9) * 1.0 : 0.5 + Math.sin(this.elapsed * 3) * 0.2;
      this.timeLeft -= d;
      if (this.game.player.vehicle || this.game.dead) { this.end(false, 'Get on foot - the cart only leans on foot'); return; }
      if (this.timeLeft <= 0) { this.end(false, 'Ran out of time'); return; }
      this.game.frameBlips.push(this.blip);
      this.setHud(`LEAN CATCH ${this.catches}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${leaning ? 'LEANING - CATCH!' : 'level - wait for the lean'}`);
    } else {
      this.setHud(this.near(5.5) && !this.game.player.vehicle && !this.game.dead ? 'Lean Catch - catch only while the cart leans' : '');
    }

    const inter = (this.game as any).interact;
    if (!inter || typeof inter.offer !== 'function' || !this.near(5.5) || this.game.player.vehicle || this.game.dead) return;
    if (!this.active) {
      inter.offer({
        id: 'bottle-cart-start', x: CX, y: 1, z: CZ, r: 5.5, priority: 4,
        label: `Start Lean Catch - 120s, each lean catch ${PAY.petty} dollars, 6 pays ${PAY.job} dollars`,
        act: () => this.startRun(),
      });
      return;
    }
    const leaning = Math.abs(this.lean) >= LEAN_MIN;
    inter.offer({
      id: 'bottle-cart-catch', x: CX, y: 1, z: CZ, r: 5.5, priority: 5,
      label: leaning ? `Catch bottle - LEANING! +${PAY.petty} dollars` : 'Catch bottle - level, no roll (-10s)',
      act: () => this.catchBottle(),
    });
  }

  debug() {
    return { active: this.active, visible: this.group.visible, catches: this.catches, timeLeft: Math.ceil(this.timeLeft), lean: Math.round(this.lean * 100) / 100, leaning: Math.abs(this.lean) >= LEAN_MIN, car: !!this.car };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.dropCar();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !(o as any).isInstancedMesh) { m.geometry.dispose(); if (m.material === this.lampMat) m.material.dispose(); } });
    this.ring.remove();
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).bottleCartRun;
  }
}
