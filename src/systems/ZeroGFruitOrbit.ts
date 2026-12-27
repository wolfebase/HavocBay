// clearing: 24
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { keyHint } from '../ui/KeyHint';

const CX = 100, CZ = -1810, GY = 89.8;
const NEAR = 300;
const PX = CX - 9; // toss pole (west point of the ellipse)
const EX = CX, EZ = CZ, A = 9, B = 5.5; // orbit ellipse radii
const PERIOD = 7; // seconds for one slow loop
const RUN_S = 240;
const BASKET_MIN = PX, BASKET_MAX = EX + A;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  _c.set(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}
function part(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): void {
  geo = geo.toNonIndexed();
  const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)).setPosition(x, y, z);
  geo.applyMatrix4(m);
  parts.push(tint(geo, color));
}
function merged(parts: THREE.BufferGeometry[], roughness: number): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness }));
  mesh.receiveShadow = true;
  return mesh;
}

export class ZeroGFruitOrbit implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private open = false;
  private catches = 0;
  private misses = 0;
  private flying = false;
  private phase = 0; // 0 at the pole, 1 back at the pole
  private checkT = 0;
  private basketX = BASKET_MAX;
  private shownBasketX = -1;
  private fruit: THREE.Mesh | null = null;
  private fruitMat = mats.unique({ color: 0xff8c2e, roughness: 0.55, emissive: 0x992200, emissiveIntensity: 0.25 });
  private beaconMat = mats.uniqueBasic({ color: 0xffd23f });
  private beacon: THREE.Mesh | null = null;
  private basketGroup = new THREE.Group();
  private rings: InstBatch;
  private basketRing: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ff8c2e', size: 9 };

  constructor(private game: Game) {
    (game as any).zeroGFruitOrbit = this;
    this.group.name = 'zero-g-fruit-orbit';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('ring', 4, { owner: this.group });
    const spots: [number, number, number][] = [[PX, EZ, 1.4], [EX + A, EZ, 1.4], [EX, EZ - B, 1.2], [EX, EZ + B, 1.2]];
    const cols = [0xff8c2e, 0x3cdc5a, 0x35e0ff, 0xffd23f];
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(spots[i][0], GY + 0.06, spots[i][1]);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(cols[i]));
    }
    this.basketRing = inst.add('ringThin', { x: this.basketX, y: GY + 0.06, z: CZ, scale: 1.6, color: 0x3cdc5a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false); });
  }

  private build() {
    // Toss pole + rail + ground pad, one merged vertex-coloured mesh.
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.CylinderGeometry(0.16, 0.24, 3.2, 10), 0x2f6f8f, PX, GY + 1.6, CZ);
    part(parts, new THREE.BoxGeometry(1.6, 0.14, 0.14), 0x8a5a3a, PX + 0.4, GY + 3.15, CZ);
    part(parts, new THREE.BoxGeometry(1.1, 0.14, 1.1), 0x3a3f46, PX, GY + 0.07, CZ);
    part(parts, new THREE.BoxGeometry(0.12, 0.5, 0.12), 0x9aa0a8, PX - 0.45, GY + 0.25, CZ + 0.45);
    part(parts, new THREE.BoxGeometry(0.12, 0.5, 0.12), 0x9aa0a8, PX + 0.45, GY + 0.25, CZ + 0.45);
    part(parts, new THREE.BoxGeometry(0.12, 0.5, 0.12), 0x9aa0a8, PX - 0.45, GY + 0.25, CZ - 0.45);
    part(parts, new THREE.BoxGeometry(0.12, 0.5, 0.12), 0x9aa0a8, PX + 0.45, GY + 0.25, CZ - 0.45);
    // basket rail along the diameter (z = CZ), sleepers + posts
    part(parts, new THREE.BoxGeometry(BASKET_MAX - BASKET_MIN + 2, 0.12, 0.5), 0x6e6258, (BASKET_MIN + BASKET_MAX) / 2, GY + 0.06, CZ);
    for (let i = 0; i < 6; i++) {
      const x = BASKET_MIN + 1 + i * 3.4;
      part(parts, new THREE.BoxGeometry(0.5, 0.1, 1.1), 0x8a5a3a, x, GY + 0.03, CZ);
    }
    // low ellipse pad under the orbit (flat paint only, lanes stay clear)
    part(parts, new THREE.BoxGeometry(2 * A + 2, 0.08, 2 * B + 2), 0x2a4a3a, EX, GY + 0.04, EZ);
    const staticMesh = merged(parts, 0.8);
    if (staticMesh) this.group.add(staticMesh);
    this.beacon = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 10), this.beaconMat);
    this.beacon.position.set(PX, GY + 3.35, CZ);
    this.myGeos.push(this.beacon.geometry);
    this.group.add(this.beacon);

    // The one fruit: orange sphere + leaf, merged, emissive so it reads from the air.
    const fparts: THREE.BufferGeometry[] = [];
    part(fparts, new THREE.SphereGeometry(0.34, 14, 10), 0xff8c2e, 0, 0, 0);
    part(fparts, new THREE.BoxGeometry(0.05, 0.22, 0.05), 0x5a3a1e, 0, 0.4, 0);
    part(fparts, new THREE.BoxGeometry(0.3, 0.05, 0.16), 0x2f8f3a, 0.12, 0.5, 0, 0, 0, 0.3);
    const fgeo = mergeGeometries(fparts, false);
    fparts.forEach((g) => g.dispose());
    if (fgeo) {
      this.myGeos.push(fgeo);
      this.fruit = new THREE.Mesh(fgeo, this.fruitMat);
      this.fruit.position.set(PX, GY + 2.9, CZ);
      this.group.add(this.fruit);
    }

    // Basket on its own group so it can slide the rail.
    const bparts: THREE.BufferGeometry[] = [];
    part(bparts, new THREE.CylinderGeometry(0.62, 0.42, 0.55, 14), 0xd8b06a, 0, 0.45, 0);
    part(bparts, new THREE.TorusGeometry(0.62, 0.05, 8, 20), 0x8a5a3a, 0, 0.72, 0, Math.PI / 2);
    part(bparts, new THREE.BoxGeometry(0.14, 0.22, 0.14), 0x3a3f46, -0.35, 0.11, 0);
    part(bparts, new THREE.BoxGeometry(0.14, 0.22, 0.14), 0x3a3f46, 0.35, 0.11, 0);
    part(bparts, new THREE.BoxGeometry(0.14, 0.22, 0.14), 0x3a3f46, 0, 0.11, 0.35);
    part(bparts, new THREE.BoxGeometry(0.14, 0.22, 0.14), 0x3a3f46, 0, 0.11, -0.35);
    const bmesh = merged(bparts, 0.75);
    if (bmesh) { this.basketGroup.add(bmesh); }
    this.basketGroup.position.set(this.basketX, GY, CZ);
    this.group.add(this.basketGroup);

    props.add(this.group, 'stall', { x: CX + 2, y: GY, z: CZ - 10.5, text: 'ZERO-G\nFRUIT ORBIT', color: 0xff8c2e });
    props.add(this.group, 'lamp', { x: CX - 13, y: GY, z: CZ + 8 });
    props.add(this.group, 'floodlight', { x: CX + 13, y: GY, z: CZ + 8, rotY: -0.7, color: 0xff8c2e });
    props.add(this.group, 'neon', { x: CX, y: GY + 4.2, z: CZ - 11.2, text: 'ORBIT', color: 0xff8c2e });
    props.add(this.group, 'crates', { x: CX + 7, y: GY, z: CZ - 8, rotY: 0.3 });
    props.add(this.group, 'bench', { x: CX - 13, y: GY, z: CZ - 2, rotY: 0.4 });
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 10 && h < 18;
  }

  private start() {
    if (this.running || !this.isOpen()) return;
    if (!charge(this.game, PAY.petty, 'zero-g fruit orbit entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`);
      return;
    }
    this.running = true;
    this.timeLeft = RUN_S;
    this.catches = 0;
    this.misses = 0;
    this.flying = false;
    this.phase = 0;
    this.basketX = BASKET_MAX;
    this.shownBasketX = -1;
    if (this.fruit) { this.fruit.visible = true; this.fruit.position.set(PX, GY + 2.9, CZ); }
    this.game.bus.emit('mission', { kind: 'start', id: 'zero-g-fruit-orbit', text: 'Zero-G Fruit Orbit' });
    this.game.hud.toast('FRUIT ORBIT', `Slide the basket to the pole as the fruit returns - ${keyHint('A', true)} / ${keyHint('D', true)}, hold ${keyHint('E', true)} to toss`);
  }

  private toss() {
    if (!this.running || this.flying) return;
    this.flying = true;
    this.phase = 0;
    this.checkT = 0;
    this.basketX = BASKET_MAX;
    this.shownBasketX = -1;
    if (this.fruit) this.fruit.visible = true;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, position: new THREE.Vector3(PX, GY + 2.9, CZ) });
  }

  private fruitPos(): void {
    if (!this.fruit) return;
    const th = Math.PI + this.phase * Math.PI * 2;
    this.fruit.position.set(EX + A * Math.cos(th), GY + 2.1 + 0.35 * Math.sin(th * 2), EZ + B * Math.sin(th));
    this.fruit.rotation.x += 0.12;
    this.fruit.rotation.z += 0.08;
  }

  private catchCheck() {
    if (!this.flying) return;
    const th = Math.PI + this.phase * Math.PI * 2;
    const fx = EX + A * Math.cos(th), fz = EZ + B * Math.sin(th);
    if (this.phase >= 0.92 && Math.abs(fx - this.basketX) < 1.5 && Math.abs(fz - CZ) < 1.8) {
      this.flying = false;
      this.catches++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(fx, GY + 2, fz) });
      this.game.hud.toast(`CAUGHT x${this.catches}`, this.catches >= 5 ? 'five catches - payout!' : `${5 - this.catches} more to pay out`);
      if (this.fruit) this.fruit.position.set(PX, GY + 2.9, CZ);
      if (this.catches >= 5) {
        const perfect = this.misses === 0;
        this.game.bus.emit('cash', { amount: perfect ? PAY.score : PAY.job, reason: perfect ? 'perfect fruit orbit' : 'fruit orbit 5 catches' });
        this.game.hud.toast(perfect ? 'PERFECT ORBIT' : 'FIVE CATCHES', `+${perfect ? PAY.score : PAY.job} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'zero-g-fruit-orbit' });
        this.endRun(true);
      }
    } else if (this.phase >= 1) {
      this.flying = false;
      this.misses++;
      const lost = takeUpTo(this.game, PAY.petty, 'uncaught orbit fruit');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/back_001.ogg', { volume: 0.5, position: new THREE.Vector3(PX, GY + 2.9, CZ) });
      this.game.hud.toast('IT LOOPED BACK UNCAUGHT', lost > 0 ? `-${lost} dollars - the basket was not at the pole` : 'the basket was not at the pole');
      if (this.fruit) this.fruit.position.set(PX, GY + 2.9, CZ);
    }
  }

  private endRun(_ok: boolean) {
    if (!this.running) return;
    this.running = false;
    this.flying = false;
    this.phase = 0;
    if (this.fruit) { this.fruit.visible = true; this.fruit.position.set(PX, GY + 2.9, CZ); }
    this.setHud('');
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
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.open = this.isOpen();
    const p = this.game.player.position;
    const atPole = !this.game.player.vehicle && !this.game.dead && Math.abs(p.x - PX) < 3.5 && Math.abs(p.z - CZ) < 3.5;

    if (!this.running) {
      if (atPole) {
        if (this.open) {
          (this.game as any).interact?.offer({
            id: 'zero-g-fruit-orbit', x: PX, y: GY + 1, z: CZ, r: 4, priority: 4,
            label: `Fruit Orbit - ${PAY.petty} dollars entry, 4 minutes`,
            act: () => this.start(),
          });
          this.setHud(`FRUIT ORBIT - ${PAY.petty} dollars in, catch 5 on the return for ${PAY.job} dollars`);
        } else this.setHud('FRUIT ORBIT - opens 10:00-18:00');
      } else this.setHud('');
    } else {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) {
        this.game.hud.toast('TIME UP', `${this.catches} catches - 5 pays out`);
        this.game.bus.emit('mission', { kind: 'fail', id: 'zero-g-fruit-orbit' });
        this.endRun(false);
      } else {
        // basket: A/D (and the phone stick), clamped to the rail
        const inp = this.game.input;
        const ax = inp && Math.abs(inp.stickX) > 0.05 ? inp.stickX : (inp ? inp.axis('KeyA', 'KeyD') : 0);
        if (ax !== 0) this.basketX = THREE.MathUtils.clamp(this.basketX + ax * 6.5 * d, BASKET_MIN, BASKET_MAX);
        if (atPole && !this.flying) {
          (this.game as any).interact?.offer({
            id: 'zero-g-fruit-orbit-toss', x: PX, y: GY + 1, z: CZ, r: 4, priority: 5, hold: 0.5,
            label: 'Toss the fruit - it loops back to the pole',
            act: () => this.toss(),
          });
        }
        const secs = Math.ceil(this.timeLeft);
        this.setHud(`CATCHES ${this.catches}/5  misses ${this.misses}  ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left${this.flying ? ' - fruit is orbiting!' : ' - hold the prompt at the pole'}`);
      }
    }

    if (this.flying) {
      this.phase += d / PERIOD;
      if (this.phase > 1) this.phase = 1;
      this.fruitPos();
      this.checkT += d;
      if (this.checkT >= 0.1) { this.checkT = 0; this.catchCheck(); }
    } else if (this.fruit) {
      // idle fruit rests on the pole, gently bobbing for the Show camera
      this.fruit.position.y = GY + 2.9 + Math.sin(this.game.time * 1.4) * 0.06;
    }
    if (Math.abs(this.basketX - this.shownBasketX) > 0.01) {
      this.shownBasketX = this.basketX;
      this.basketGroup.position.x = this.basketX;
      this.basketRing.set(this.basketX, GY + 0.06, CZ, 1.6);
    }
    if (this.beacon) this.beaconMat.color.setHex(this.running ? (Math.sin(this.game.time * 5) > 0 ? 0xffd23f : 0xff8c2e) : 0xffd23f);
    if (near) this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, catches: this.catches, misses: this.misses, flying: this.flying, phase: Math.round(this.phase * 100) / 100, basketX: Math.round(this.basketX * 10) / 10, open: this.open };
  }

  busy() { return this.running; }

  dispose() {
    this.disposed = true;
    this.endRun(false);
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.fruitMat.dispose();
    this.beaconMat.dispose();
    this.rings.dispose();
    this.basketRing.remove();
    this.hud?.remove();
    delete (this.game as any).zeroGFruitOrbit;
  }
}
