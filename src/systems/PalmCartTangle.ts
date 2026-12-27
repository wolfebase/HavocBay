/**
 * Palm Cart Tangle - the Line Tow. The fun is G7 towing as a chain: one
 * strap, anchored on the tow gantry at the head of the row, pulls every
 * tipped cart back upright in line. You haul the head cart and the row
 * follows, not cart by cart. Start a 150 s tow, hold 1 s to haul only
 * while the strap is taut: a slack haul burns 10 s, hauling before the
 * strap is fully taut slides the cart into the lane (+25 heat). Each
 * haul pays PAY.petty, all six bank PAY.job. East pavement of street
 * x = 492, ground y 0. At rest only the CARTS neon and one ring; the
 * merged hero (coral cart front + gantry + kerb rail), PropKit dressing
 * and one parked car appear only while a tow is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = 504.5, CZ = 300; // east pavement of street x = 492 (12.5 m off the centre line)
const NEAR = 300;
const N = 6, SPACING = 2.2, TOW_TIME = 150, HAUL_TIME = 1.1, TAUT_TIME = 2.2;
const SAND = 0xe8c98a, CORAL = 0xff6a5e, TURQ = 0x2fd8c8, STEEL = 0x6a7078;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _col = new THREE.Color();

interface Cart { z: number; done: boolean; slide: number; dirty: boolean }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}

function cartGeometry(): THREE.BufferGeometry | null {
  const list: THREE.BufferGeometry[] = [];
  part(list, new THREE.BoxGeometry(1.15, 0.42, 0.85), CORAL, 0, 0.38, 0);
  part(list, new THREE.BoxGeometry(1.0, 0.34, 0.7), SAND, 0, 0.72, 0);
  part(list, new THREE.BoxGeometry(1.18, 0.07, 0.9), TURQ, 0, 0.18, 0);
  part(list, new THREE.BoxGeometry(0.08, 0.5, 0.08), 0x5a4632, -0.62, 0.55, 0);
  part(list, new THREE.BoxGeometry(0.08, 0.5, 0.08), 0x5a4632, 0.62, 0.55, 0);
  part(list, new THREE.CylinderGeometry(0.24, 0.24, 0.1, 12), 0x2b2b2e, -0.45, 0.24, 0, Math.PI / 2);
  part(list, new THREE.CylinderGeometry(0.24, 0.24, 0.1, 12), 0x2b2b2e, 0.45, 0.24, 0, Math.PI / 2);
  const geo = mergeGeometries(list, false);
  list.forEach((g) => g.dispose());
  return geo;
}

/** One merged hero: coral cart front, tow-strap gantry, kerb rail. */
function heroGeometry(): THREE.BufferGeometry | null {
  const list: THREE.BufferGeometry[] = [];
  // Coral cart front at the head of the row.
  part(list, new THREE.BoxGeometry(1.6, 0.5, 1.0), CORAL, CX, 0.55, CZ - 6.4);
  part(list, new THREE.BoxGeometry(1.68, 0.08, 1.08), TURQ, CX, 0.84, CZ - 6.4);
  part(list, new THREE.BoxGeometry(1.3, 0.3, 0.8), SAND, CX, 0.98, CZ - 6.4);
  part(list, new THREE.CylinderGeometry(0.28, 0.28, 0.12, 12), 0x2b2b2e, CX - 0.6, 0.28, CZ - 6.4, Math.PI / 2);
  part(list, new THREE.CylinderGeometry(0.28, 0.28, 0.12, 12), 0x2b2b2e, CX + 0.6, 0.28, CZ - 6.4, Math.PI / 2);
  // Tow gantry: two posts and a top beam across the row.
  part(list, new THREE.BoxGeometry(0.18, 2.6, 0.18), STEEL, CX - 1.5, 1.3, CZ - 7.0);
  part(list, new THREE.BoxGeometry(0.18, 2.6, 0.18), STEEL, CX + 1.5, 1.3, CZ - 7.0);
  part(list, new THREE.BoxGeometry(3.4, 0.18, 0.18), TURQ, CX, 2.6, CZ - 7.0);
  part(list, new THREE.BoxGeometry(3.4, 0.1, 0.1), STEEL, CX, 2.1, CZ - 7.0);
  // Kerb rail along the pavement edge, clear of the 9 m road.
  for (let i = 0; i <= 6; i++) part(list, new THREE.BoxGeometry(0.12, 0.9, 0.12), TURQ, 502.4, 0.45, CZ - 6 + i * 2);
  part(list, new THREE.BoxGeometry(0.1, 0.1, 12.4), STEEL, 502.4, 0.9, CZ);
  const geo = mergeGeometries(list, false);
  list.forEach((g) => g.dispose());
  return geo;
}

export class PalmCartTangle implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private dress = new THREE.Group();
  private carts!: InstBatch;
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff6a5e', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private cartList: Cart[] = [];
  private disposed = false;
  private live = false;
  private elapsed = 0;
  private hauled = 0;
  private tension = 0; // 0 slack .. 1 fully taut
  private hauling = false;
  private haulT = 0;
  private haulSlide = false;
  private car: Vehicle | null = null;
  private lampMat: THREE.MeshStandardMaterial;
  private heroGeo: THREE.BufferGeometry | null = null;
  private strapGeo = new THREE.BoxGeometry(0.16, 0.05, 1);
  private strap: THREE.Mesh;
  private audioPos = new THREE.Vector3(CX, 1, CZ);

  constructor(private game: Game) {
    (game as any).palmCartTangle = this;
    this.group.name = 'palm-cart-tangle';
    this.dress.name = 'palm-cart-dress';
    this.dress.visible = false;
    this.group.add(this.dress);
    game.gfx.scene.add(this.group);
    // At rest: only the CARTS sign and one ring (radius 2.5 m).
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'CARTS', color: TURQ });
    if (!inst.hasKind('palm-cart')) {
      const cg = cartGeometry();
      if (cg) inst.defineKind('palm-cart', cg, mats.std({ vertexColors: true, roughness: 0.7 }));
    }
    this.carts = inst.batch('palm-cart', N, { owner: this.group, color: 0xffffff });
    this.carts.visible = false;
    for (let i = 0; i < N; i++) this.cartList.push({ z: CZ + (i - (N - 1) / 2) * SPACING, done: false, slide: 0, dirty: true });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: CORAL, owner: this.group });
    // Dressing, shown only while a tow is live (6 PropKit props in all).
    this.heroGeo = heroGeometry();
    if (this.heroGeo) {
      const hero = new THREE.Mesh(this.heroGeo, mats.std({ vertexColors: true, roughness: 0.7 }));
      hero.castShadow = false; hero.receiveShadow = true;
      hero.matrixAutoUpdate = false; hero.updateMatrix();
      this.dress.add(hero);
    }
    this.lampMat = mats.unique({ color: 0x332211, emissive: CORAL, emissiveIntensity: 0.3 });
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 8), this.lampMat);
    lamp.position.set(CX, 2.85, CZ - 7.0);
    this.dress.add(lamp);
    this.strap = new THREE.Mesh(this.strapGeo, mats.basic({ color: TURQ }));
    this.strap.castShadow = false;
    this.dress.add(this.strap);
    props.add(this.dress, 'lamp', { x: 507, z: CZ - 6.8 });
    props.add(this.dress, 'floodlight', { x: 502.8, z: CZ + 6.5, rotY: Math.PI / 2 });
    props.add(this.dress, 'stall', { x: 507.5, z: CZ + 4, rotY: -Math.PI / 2, text: 'CARTS', color: CORAL });
    props.add(this.dress, 'desk', { x: 507.2, z: CZ - 2, rotY: -Math.PI / 2, text: 'TOW' });
    props.add(this.dress, 'cones', { x: 502.8, z: CZ - 1, rotY: Math.PI / 2 });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    this.paintAll();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private paint(i: number) {
    const c = this.cartList[i];
    let prog = 0, x = CX - 1.3;
    if (c.done) { prog = 1; x = CX + c.slide; }
    else if (this.hauling && i === this.hauled) {
      prog = Math.min(1, this.haulT / HAUL_TIME);
      x = CX - 1.3 + (CX + (this.haulSlide ? -1.4 : 0) - (CX - 1.3)) * prog;
    } else if (this.hauling) x += prog === 0 ? Math.min(1, this.haulT / HAUL_TIME) * 0.25 : 0; // row pulled along
    _e.set(0, 0, -prog * 1.35); _q.setFromEuler(_e);
    _p.set(x, 0.33 + prog * 0.12, c.z); _s.set(1, 1, 1);
    _m.compose(_p, _q, _s);
    this.carts.setMatrixAt(i, _m);
    this.carts.setColorAt(i, _col.setHex(c.done ? 0xffffff : this.hauling && i === this.hauled ? 0xffd23f : 0x9a9a9a));
  }

  private paintAll() { for (let i = 0; i < N; i++) this.paint(i); }

  private headZ(): number { return CZ + (this.hauled - (N - 1) / 2) * SPACING; }

  start() {
    if (this.disposed || this.live) return;
    this.live = true; this.elapsed = 0; this.hauled = 0;
    this.tension = 0; this.hauling = false; this.haulT = 0;
    for (const c of this.cartList) { c.done = false; c.slide = 0; }
    this.dress.visible = true;
    this.carts.visible = true;
    if (!this.car) {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(508.5, 0.9, CZ + 9.5), 0, TURQ);
      v.input.handbrake = true;
      this.car = v;
    }
    this.paintAll();
    this.game.hud.toast('LINE TOW', `Hold to haul when the strap is taut - 6 carts pay ${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: this.audioPos });
  }

  stop() {
    if (!this.live) return;
    this.live = false; this.hauling = false; this.tension = 0;
    this.dress.visible = false;
    this.carts.visible = false;
    if (this.car && this.game.player.vehicle !== this.car && !this.car.destroyed) this.game.removeVehicle(this.car);
    this.car = null;
    this.setHud('');
  }

  busy(): boolean { return this.live; }

  /** Hold-to-work haul. Slack costs 10 s; hauling before fully taut slides the cart. */
  haul() {
    if (!this.live || this.hauling || this.hauled >= N) return;
    if (this.tension < 0.75) {
      this.elapsed += 10;
      this.tension = 0.35;
      this.game.hud.toast('SLACK HAUL', '-10 s left - wait for the strap to tauten');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: this.audioPos });
      return;
    }
    this.hauling = true; this.haulT = 0; this.haulSlide = this.tension < 1;
    if (this.haulSlide) this.game.hud.toast('TOO FAST', 'The cart is sliding into the lane');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/whoosh_001.ogg', { volume: 0.4, position: this.audioPos });
  }

  private finishHaul() {
    const c = this.cartList[this.hauled];
    c.done = true; c.slide = this.haulSlide ? -1.4 : 0;
    this.hauled++; this.hauling = false; this.tension = 0;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'line tow haul' });
    if (this.haulSlide) {
      this.game.wanted.addHeat(25);
      this.game.hud.toast('IN THE LANE', `+25 heat - cart ${this.hauled} of ${N}`);
    } else {
      this.game.hud.toast(`CART BACK IN LINE ${this.hauled}/${N}`, `+${PAY.petty} dollars`);
    }
    if (this.hauled >= N) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'line tow complete' });
      this.game.hud.toast('LINE TOW BANKED', `+${PAY.job} dollars - all six carts upright`);
      this.stop();
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    if (!this.live) {
      this.setHud('');
    } else {
      this.elapsed += d;
      if (this.elapsed >= TOW_TIME) {
        this.game.hud.toast('TOW TIME UP', `${this.hauled} of ${N} carts back in line`);
        this.stop();
        return;
      }
      if (this.hauling) {
        this.haulT += d;
        if (this.haulT >= HAUL_TIME) this.finishHaul();
      } else {
        this.tension = Math.min(1, this.tension + d / TAUT_TIME);
      }
      this.paintAll();
      // Strap from the gantry to the head cart; it sags while slack.
      const len = Math.max(0.5, this.headZ() - (CZ - 7.0));
      _p.set(CX, 0.8 - (1 - this.tension) * 0.25, CZ - 7.0 + len / 2);
      _q.identity(); _s.set(1, 1, len);
      _m.compose(_p, _q, _s);
      this.strap.matrixAutoUpdate = false;
      this.strap.matrix.copy(_m);
      this.lampMat.emissiveIntensity = this.hauling ? 2.2 : 1.1 + Math.sin(this.game.time * 6) * 0.8;
      this.setHud(`LINE TOW ${this.hauled}/${N} - ${Math.ceil(TOW_TIME - this.elapsed)}s - ${this.hauling ? 'HAULING' : this.tension >= 1 ? 'STRAP TAUT' : 'STRAP TAUTENING'}`);
      this.game.frameBlips.push(this.blip);
    }
    if (this.game.player.vehicle || this.game.dead) return;
    const p = this.game.player.position;
    if ((p.x - CX) * (p.x - CX) + (p.z - CZ) * (p.z - CZ) >= 64) return;
    if (!this.live) {
      (this.game as any).interact?.offer({
        id: 'palm-cart-tow-start', x: CX, y: 1, z: CZ, r: 6, priority: 2,
        label: `Start the line tow - 150 s, 6 carts pay ${PAY.job} dollars`, act: () => this.start(),
      });
    } else if (!this.hauling && this.hauled < N) {
      (this.game as any).interact?.offer({
        id: 'palm-cart-tow-haul', x: CX, y: 1, z: this.headZ(), r: 5, priority: 3, hold: 1,
        label: this.tension < 0.75 ? `Haul cart ${this.hauled + 1}/${N} - strap slack, wait` : this.tension < 1 ? `Haul cart ${this.hauled + 1}/${N} - rushing slides it` : `Haul cart ${this.hauled + 1}/${N} - strap taut, +${PAY.petty} dollars`,
        act: () => this.haul(),
      });
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, hauled: this.hauled, tension: Math.round(this.tension * 100) / 100, remaining: this.live ? Math.max(0, Math.ceil(TOW_TIME - this.elapsed)) : 0 };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.car && this.game.player.vehicle !== this.car && !this.car.destroyed) this.game.removeVehicle(this.car);
    this.car = null;
    this.carts?.dispose();
    this.ring?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.heroGeo?.dispose();
    this.strapGeo.dispose();
    this.lampMat.dispose();
    delete (this.game as any).palmCartTangle;
  }
}
