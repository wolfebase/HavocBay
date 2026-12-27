import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

// The fun is: one tipped box knocks the next toward the kerb - stop the first rolling
// box and the whole chain dies. Pavement east of street x = 410 (kerb at 419), y 0.
// Boxes roll west only on the pavement; a box reaching the kerb has entered a lane.
const CX = 422, CZ = -28;
const NEAR = 300;
const KERB_X = 419.4;
const CART_X = 432.5;
const START_X = 431;
const SPACING = 1.3;
const SPEED = 1.8;
const N = 8;
const TEAL = 0x2fb8a6, SAND = 0xd9b98a, CORAL = 0xff6a5a, STEEL = 0x8fa4ae;

const _m = new THREE.Matrix4();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class PalmMiddleCartTip implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private live = new THREE.Group();
  private boxes!: InstBatch;
  private ring!: ReturnType<typeof inst.add>;
  private targetRing!: ReturnType<typeof inst.add>;
  private cartGeo: THREE.BufferGeometry | null = null;
  private cartMesh: THREE.Mesh | null = null;
  private cartTilt = 0;
  private ped: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff6a5a', size: 9, job: true };
  private disposed = false;
  private active = false;
  private remain = 0;
  private nextAuto = 0;
  private xs: number[] = [];
  private state: number[] = []; // 0 waiting, 1 rolling, 2 stopped, 3 spilled
  private activeIdx = -1;
  private gap = 0;
  private stops = 0;
  private paid = false;
  private checkAcc = 0;

  constructor(private game: Game) {
    (game as any).palmMiddleCartTip = this;
    this.group.name = 'palm-middle-cart-tip';
    this.live.name = 'palm-middle-cart-tip-live';
    this.group.add(this.live);
    this.game.gfx.scene.add(this.group);
    this.nextAuto = this.game.time + 15;
    for (let i = 0; i < N; i++) { this.xs.push(START_X - i * SPACING); this.state.push(0); }

    // At rest only the CART sign and one 3 m ring on the pavement.
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'CART', color: CORAL });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: CORAL, owner: this.group });

    // Live-only dressing, all east of the kerb.
    props.add(this.live, 'lamp', { x: 424, z: -33, color: SAND });
    props.add(this.live, 'stall', { x: 434.5, z: -33.5, rotY: -Math.PI / 2, text: 'DELIVERY', color: TEAL });
    props.add(this.live, 'cones', { x: 425.5, z: -23.5, rotY: Math.PI / 2, color: CORAL });

    this.buildCart();

    this.boxes = inst.batch('box', N, { owner: this.live, base: _m.clone().makeScale(1.1, 1.1, 1.1) });
    for (let i = 0; i < N; i++) {
      _m.makeTranslation(this.xs[i], 0.55, CZ);
      this.boxes.setMatrixAt(i, _m);
      this.boxes.setColorAt(i, new THREE.Color(i % 3 === 0 ? TEAL : i % 3 === 1 ? SAND : CORAL));
    }
    this.boxes.visible = false;

    this.targetRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.4, color: TEAL, owner: this.live });
    this.targetRing.setVisible(false);

    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('worker', false, () => 0.57));
    this.ped.object.position.set(428.5, 0, -24.5);
    this.ped.object.rotation.y = -Math.PI / 2;
    this.ped.whenReady.then(() => { if (!this.disposed) this.ped?.play('idle', 0); }).catch(() => {});
    this.live.add(this.ped.object);
    this.live.visible = false;

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildCart() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => { parts.push(tint(g.toNonIndexed(), hex)); };
    // Flatbed delivery cart at 0, built once into one merged mesh (vertex colours, one material).
    push(new THREE.BoxGeometry(2.6, 0.18, 1.5).translate(0, 0.62, 0), TEAL); // bed
    push(new THREE.BoxGeometry(2.7, 0.12, 1.6).translate(0, 0.52, 0), 0x54626c); // underframe
    push(new THREE.BoxGeometry(0.12, 0.85, 1.5).translate(1.3, 1.05, 0), TEAL); // push handle end
    push(new THREE.CylinderGeometry(0.09, 0.09, 1.5, 8).rotateX(Math.PI / 2).translate(1.34, 1.42, 0), STEEL); // handle bar
    push(new THREE.BoxGeometry(0.14, 0.7, 1.5).translate(-1.28, 1.05, 0), 0x2f8f5b); // back board
    push(new THREE.CylinderGeometry(0.34, 0.34, 0.16, 12).rotateX(Math.PI / 2).translate(0.85, 0.34, -0.72), 0x22262b); // wheels
    push(new THREE.CylinderGeometry(0.34, 0.34, 0.16, 12).rotateX(Math.PI / 2).translate(0.85, 0.34, 0.72), 0x22262b);
    push(new THREE.CylinderGeometry(0.34, 0.34, 0.16, 12).rotateX(Math.PI / 2).translate(-0.85, 0.34, -0.72), 0x22262b);
    push(new THREE.CylinderGeometry(0.34, 0.34, 0.16, 12).rotateX(Math.PI / 2).translate(-0.85, 0.34, 0.72), 0x22262b);
    push(new THREE.BoxGeometry(0.7, 0.1, 1.2).translate(0, 0.77, 0), SAND); // strap
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.cartGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 }));
    mesh.position.set(CART_X, 0, CZ);
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.cartMesh = mesh;
    this.live.add(mesh);
  }

  busy() { return this.active; }

  start() {
    if (this.disposed || this.active) return;
    this.active = true;
    this.remain = 60 + Math.random() * 30;
    this.gap = 0.8; this.stops = 0; this.paid = false; this.checkAcc = 0; this.cartTilt = 0;
    for (let i = 0; i < N; i++) { this.xs[i] = START_X - i * SPACING; this.state[i] = 0; this.boxes.setMatrixAt(i, _m.makeTranslation(this.xs[i], 0.55, CZ)); }
    this.activeIdx = -1;
    this.boxes.visible = true;
    this.live.visible = true;
    this.game.hud.toast('CART TIPPED!', 'Stop the first rolling box - the chain dies');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.end(); }
  cancel() { this.end(); }
  abort() { this.end(); }

  private end() {
    if (!this.active) return;
    this.active = false;
    this.live.visible = false;
    this.boxes.visible = false;
    this.targetRing.setVisible(false);
    if (this.cartMesh) this.cartMesh.rotation.z = 0;
    this.nextAuto = this.game.time + 300;
    this.setHud('');
  }

  private stopActive() {
    if (!this.active || this.activeIdx < 0 || this.state[this.activeIdx] !== 1) return;
    const i = this.activeIdx;
    this.state[i] = 2;
    this.stops++;
    this.activeIdx = -1;
    this.gap = 1.5;
    this.remain = Math.max(0, this.remain - 10);
    this.boxes.setColorAt(i, new THREE.Color(0x3cdc5a));
    this.game.hud.toast(`BOX STOPPED ${this.stops}/6`, 'Chain broken - 10 seconds gone');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(this.xs[i], 1, CZ) });
    if (this.stops >= 6 && !this.paid) {
      this.paid = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'cart tip chain stopped' });
      this.game.hud.toast('CHAIN BROKEN!', `6 stops - +${PAY.job} dollars`);
    }
    if (this.remain <= 0) { this.end(); return; }
    if (this.state.every((s) => s === 2 || s === 3)) this.end();
  }

  private spill(i: number) {
    if (this.state[i] !== 1) return;
    this.state[i] = 3;
    this.activeIdx = -1;
    this.gap = 1.2;
    this.game.wanted.addHeat(35);
    this.game.hud.toast('BOX IN THE LANE!', 'Heat rising - stop the next one');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(this.xs[i], 1, CZ) });
    if (this.state.every((s) => s === 2 || s === 3)) this.end();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }

    if (!this.active) {
      if (this.game.time >= this.nextAuto) {
        const h = this.game.gfx.timeOfDay;
        if (h >= 9 && h < 18) this.start();
        else this.nextAuto = this.game.time + 30;
      }
      this.setHud('');
      const p0 = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p0.x - CX) ** 2 + (p0.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'palm-middle-cart-tip-join', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Join the cart tip - 6 stops pay ${PAY.job}`,
          act: () => this.start(),
        });
      }
      return;
    }

    this.remain -= d;
    if (this.remain <= 0) { this.end(); return; }
    if (this.ped && dx * dx + dz * dz < 120 * 120) this.ped.update(d);
    // Cart tips over once at the start, then stays tipped.
    if (this.cartMesh && this.cartTilt < 0.5) {
      this.cartTilt = Math.min(0.5, this.cartTilt + d * 1.4);
      this.cartMesh.rotation.z = this.cartTilt;
    }

    if (this.activeIdx < 0) {
      this.gap -= d;
      if (this.gap <= 0) {
        const nxt = this.state.findIndex((s) => s === 0);
        if (nxt >= 0) { this.activeIdx = nxt; this.state[nxt] = 1; }
        else { this.end(); return; }
      }
    } else {
      const i = this.activeIdx;
      this.xs[i] = Math.max(KERB_X, this.xs[i] - SPEED * d);
      this.boxes.setMatrixAt(i, _m.makeTranslation(this.xs[i], 0.55, CZ));
      this.targetRing.set(this.xs[i], 0.06, CZ, 1.4);
      this.targetRing.setVisible(true);
      if (this.xs[i] <= KERB_X) this.spill(i);
    }
    if (this.activeIdx < 0) this.targetRing.setVisible(false);

    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      if (this.activeIdx >= 0 && this.xs[this.activeIdx] <= KERB_X && this.state[this.activeIdx] === 1) this.spill(this.activeIdx);
    }

    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const pNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 3600;
    this.setHud(pNear ? `CART TIP ${this.stops}/6 - ${Math.ceil(this.remain)}s - stop the ringed box` : '');

    if (!this.game.dead && !this.game.player.vehicle && this.activeIdx >= 0 && this.state[this.activeIdx] === 1) {
      const i = this.activeIdx;
      if ((p.x - this.xs[i]) ** 2 + (p.z - CZ) ** 2 < 3.2 * 3.2) {
        (this.game as any).interact?.offer({
          id: 'palm-middle-cart-stop', x: this.xs[i], y: 1, z: CZ, r: 3.2, priority: 5,
          label: `Stop box ${Math.min(6, this.stops + 1)}/6 - chain dies -10s`,
          act: () => this.stopActive(),
        });
      }
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, stops: this.stops, remain: Math.max(0, Math.ceil(this.remain)), activeIdx: this.activeIdx, resolved: this.state.filter((s) => s === 2 || s === 3).length };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.cartGeo?.dispose();
    this.boxes?.dispose();
    this.ring?.remove();
    this.targetRing?.remove();
    this.hud?.remove();
    delete (this.game as any).palmMiddleCartTip;
  }
}
