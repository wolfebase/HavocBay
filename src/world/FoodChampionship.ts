/**
 * S205 - The Street Food Championship. An evening championship along the
 * avenue z = 0 from x = -164 to 164, 19:00-23:00: 10 original food trucks
 * in 5 kinds (grill, noodle, taco, kebab, dessert) parked on the north
 * sidewalk, a judges table on the south sidewalk, a winners arch, string
 * lights and 40 instanced peds queuing, tasting and browsing.
 * DO: press E at a truck for a 5-minute cooking shift - 8 orders in order,
 * A/D to pick an ingredient, hold E for 2 s to cook, a wrong ingredient
 * resets that order, completing all 8 pays 150-350 dollars; press E at the
 * judges table for a 5 dollar tasting (+20 HP, 30 s cooldown); press E at
 * the winners arch for a 3-hit timing-bar duel against the rival chef
 * (50 dollars). One merged kit + one instanced ped mesh, skipped beyond
 * 600 m or outside the evening window. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const OPEN_H = 19, CLOSE_H = 23, MAX_DIST = 600, PEDS = 40;
const JUDGES = { x: 56, z: 11.5 };
const ARCH = { x: 24, z: 13.5 };
const KIND_LABEL = ['GRILL', 'NOODLE', 'TACO', 'KEBAB', 'DESSERT'];
const KIND_BODY = [0xb03a2a, 0xe08a1a, 0x2e9e5b, 0x8a4fb0, 0xff5da2];
const KIND_TRIM = [0xffd23e, 0xfff3d8, 0x2ec4ff, 0xff8c1a, 0xffe9c8];
const INGREDIENTS: string[][] = [
  ['PATTI', 'PEPPER', 'ONION', 'SAUCE'],
  ['NOODLE', 'BROTH', 'EGG', 'SCALLION'],
  ['SHELL', 'CHILLI', 'LIME', 'CREAM'],
  ['SKIRT', 'PITA', 'TZATZIKI', 'HARBISSA'],
  ['CREAM', 'BERRY', 'HONEY', 'CRUNCH'],
];
interface Truck { x: number; z: number; kind: number; }
const TRUCK_X = [-144, -123, -102, -57, -25, 25, 57, 102, 123, 144];
const TRUCKS: Truck[] = TRUCK_X.map((x, i) => ({ x, z: -13.5, kind: i % 5 }));

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number,
  x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}
function personGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.CylinderGeometry(0.22, 0.30, 1.05, 8); body.translate(0, 0.85, 0); parts.push(tint(flat(body), 0xffffff));
  const head = new THREE.SphereGeometry(0.19, 10, 8); head.translate(0, 1.55, 0); parts.push(tint(flat(head), 0xf2c9a0));
  const legs = new THREE.BoxGeometry(0.44, 0.42, 0.24); legs.translate(0, 0.21, 0); parts.push(tint(flat(legs), 0x2b2f3a));
  for (const s of [-1, 1]) { const arm = new THREE.BoxGeometry(0.11, 0.62, 0.11); arm.translate(s * 0.34, 0.9, 0); parts.push(tint(flat(arm), 0xffffff)); }
  return mergeGeometries(parts, false)!;
}

export class FoodChampionship implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private root = new THREE.Group();
  private peds!: THREE.InstancedMesh;
  private hint: HTMLDivElement;
  private disposed = false;
  private visible = false; private open = false;
  private cooking = false; private cookTruck = 0; private cookIdx = 0;
  private cookLeft = 0; private holdT = 0; private pick = 0;
  private orders: number[] = [];
  private dueling = false; private duelHits = 0; private duelMisses = 0;
  private duelPhase = 0; private duelLeft = 0;
  private tasteCdUntil = 0; private shifts = 0; private duelsWon = 0;
  private px = new Float32Array(PEDS); private pz = new Float32Array(PEDS);
  private tx = new Float32Array(PEDS); private tz = new Float32Array(PEDS);
  private phase = new Float32Array(PEDS); private wait = new Float32Array(PEDS);
  private dummy = new THREE.Object3D(); private tmpCol = new THREE.Color();

  constructor(private game: Game) {
    (game as any).foodChampionship = this;
    this.root.name = 'food-championship'; this.root.visible = false;
    this.game.gfx.scene.add(this.root);
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    for (let i = 0; i < PEDS; i++) {
      this.px[i] = -150 + ((i * 37) % 300); this.pz[i] = i % 2 ? 11.5 : -11.5;
      this.tx[i] = this.px[i]; this.tz[i] = this.pz[i];
      this.phase[i] = i * 1.37; this.wait[i] = (i % 4) * 0.8;
    }
    this.buildKit();
    this.buildPeds();
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.folk?.dispose();
    this.hint.remove();
    delete (this.game as any).foodChampionship;
    this.game.gfx.scene.remove(this.root);
  }

  debug() {
    return { active: this.open, visible: this.visible, trucks: TRUCKS.length,
      cooking: this.cooking, dueling: this.dueling, cookIdx: this.cookIdx,
      duelHits: this.duelHits, shifts: this.shifts, duelsWon: this.duelsWon,
      hour: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    // 10 food trucks on the north sidewalk, serving window facing south.
    for (const t of TRUCKS) {
      const body = KIND_BODY[t.kind], trim = KIND_TRIM[t.kind];
      part(parts, new THREE.BoxGeometry(7.2, 2.5, 2.6), body, t.x, 1.55, t.z);
      part(parts, new THREE.BoxGeometry(7.4, 0.18, 2.8), trim, t.x, 2.86, t.z);
      part(parts, new THREE.BoxGeometry(7.0, 0.9, 0.12), 0x1a2433, t.x, 2.05, t.z + 1.32); // window band
      for (let w = 0; w < 4; w++)
        part(parts, new THREE.BoxGeometry(0.12, 0.9, 0.16), trim, t.x - 2.6 + w * 1.73, 2.05, t.z + 1.34);
      part(parts, new THREE.BoxGeometry(1.8, 0.9, 0.12), 0x8a6a3a, t.x + 2.5, 1.7, t.z + 1.32); // serving hatch
      part(parts, new THREE.BoxGeometry(0.5, 1.2, 2.2), 0xd8d8d8, t.x - 3.3, 1.2, t.z); // cab
      part(parts, new THREE.BoxGeometry(0.5, 0.8, 1.6), 0x9ac8e8, t.x - 3.3, 2.0, t.z);
      for (const dx of [-2.6, 2.6]) for (const dz of [-1.0, 1.0])
        part(parts, new THREE.CylinderGeometry(0.42, 0.42, 0.3, 12), 0x1c1c20, t.x + dx, 0.42, t.z + dz, Math.PI / 2);
      // striped awning over the serving side + grill / counter props
      part(parts, new THREE.BoxGeometry(7.6, 0.1, 1.8), body, t.x, 3.35, t.z + 1.5, -0.28);
      for (let s = 0; s < 6; s++)
        part(parts, new THREE.BoxGeometry(1.3, 0.12, 1.85), s % 2 ? 0xfff3d8 : trim, t.x - 3.2 + s * 1.28, 3.38, t.z + 1.5, -0.28);
      part(parts, new THREE.BoxGeometry(5.6, 0.7, 0.9), 0x6a4a2a, t.x, 0.65, t.z + 2.3);
      for (let g = 0; g < 5; g++)
        part(parts, new THREE.SphereGeometry(0.16, 7, 5), g % 2 ? 0xff8c1a : 0xffd23e, t.x - 2.2 + g * 1.1, 1.08, t.z + 2.3);
      part(parts, new THREE.CylinderGeometry(0.28, 0.34, 0.9, 10), 0x8a8f99, t.x + 3.2, 3.4, t.z - 0.8); // chimney
      // queue rope posts in front of the truck
      for (let q = 0; q < 3; q++)
        part(parts, new THREE.BoxGeometry(0.1, 0.9, 0.1), 0xb8c0cc, t.x - 2.4 + q * 2.4, 0.45, t.z + 4.0);
      part(parts, new THREE.BoxGeometry(5.0, 0.06, 0.06), body, t.x, 0.86, t.z + 4.0);
    }
    // Judges table, south sidewalk: cloth table, 3 judge chairs, banner.
    part(parts, new THREE.BoxGeometry(6.4, 1.0, 1.6), 0xc0392b, JUDGES.x, 0.5, JUDGES.z);
    part(parts, new THREE.BoxGeometry(6.8, 0.1, 1.9), 0xfff3d8, JUDGES.x, 1.04, JUDGES.z);
    part(parts, new THREE.BoxGeometry(0.8, 0.9, 0.12), 0xffd23e, JUDGES.x, 1.5, JUDGES.z + 0.9);
    for (let j = 0; j < 3; j++) {
      const jx = JUDGES.x - 2 + j * 2;
      part(parts, new THREE.BoxGeometry(0.7, 0.45, 0.7), 0x2b2f42, jx, 0.23, JUDGES.z - 1.3);
      part(parts, new THREE.BoxGeometry(0.7, 0.9, 0.12), 0x2b2f42, jx, 0.85, JUDGES.z - 1.65);
      part(parts, new THREE.BoxGeometry(0.45, 0.9, 0.3), 0xffffff, jx, 0.45, JUDGES.z - 1.3);
      part(parts, new THREE.SphereGeometry(0.19, 9, 7), 0xf2c9a0, jx, 1.32, JUDGES.z - 1.3);
    }
    for (const dx of [-3.6, 3.6])
      part(parts, new THREE.CylinderGeometry(0.09, 0.09, 3.6, 6), 0x4a3220, JUDGES.x + dx, 1.8, JUDGES.z);
    part(parts, new THREE.BoxGeometry(8.2, 1.1, 0.12), 0x2ec4ff, JUDGES.x, 3.9, JUDGES.z);
    // Winners arch over the south sidewalk at ARCH.x.
    for (const dx of [-6, 6]) {
      part(parts, new THREE.BoxGeometry(0.5, 4.4, 0.5), 0xffd23e, ARCH.x + dx, 2.2, ARCH.z);
      part(parts, new THREE.BoxGeometry(0.9, 0.4, 0.9), 0xff8c1a, ARCH.x + dx, 4.4, ARCH.z);
    }
    part(parts, new THREE.BoxGeometry(12.6, 0.5, 0.5), 0xff8c1a, ARCH.x, 4.6, ARCH.z);
    part(parts, new THREE.BoxGeometry(12.2, 1.1, 0.12), 0xc0392b, ARCH.x, 3.8, ARCH.z);
    part(parts, new THREE.SphereGeometry(0.4, 10, 8), 0xffd23e, ARCH.x, 5.0, ARCH.z);
    // String-light poles + festoon bulbs across the avenue.
    for (const px of [-132, -108, -55, -27, 27, 55, 108, 132]) {
      for (const pz of [-11, 11]) {
        part(parts, new THREE.CylinderGeometry(0.09, 0.11, 3.6, 6), 0x3a3a42, px, 1.8, pz);
        for (let b = 0; b < 7; b++)
          part(parts, new THREE.SphereGeometry(0.11, 6, 5), [0xffd23e, 0xff5da2, 0x2ec4ff, 0x35e08a][b % 4],
            px - 12 + b * 4, 3.45 - Math.sin((b / 6) * Math.PI) * 0.35, pz);
      }
    }
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }));
    mesh.name = 'food-championship-kit'; mesh.castShadow = true; mesh.receiveShadow = true; mesh.frustumCulled = false;
    this.root.add(mesh);
  }

  private buildPeds() {
    this.peds = new THREE.InstancedMesh(personGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), PEDS);
    this.peds.name = 'food-championship-peds'; this.peds.frustumCulled = false;
    this.peds.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < PEDS; i++) {
      this.tmpCol.setHSL((i * 0.6180339887) % 1, 0.6, 0.55);
      this.peds.setColorAt(i, this.tmpCol);
      this.place(i, true);
    }
    this.peds.instanceMatrix.needsUpdate = true;
    if (this.peds.instanceColor) this.peds.instanceColor.needsUpdate = true;
    this.root.add(this.peds);
    this.folk = dressPeople(this.peds, 'casual', { owner: this.peds });
  }

  private place(i: number, init = false) {
    const bob = init ? 0 : Math.abs(Math.sin(this.game.time * 6 + this.phase[i])) * 0.05;
    this.dummy.position.set(this.px[i], bob, this.pz[i]);
    this.dummy.rotation.set(0, Math.atan2(this.tx[i] - this.px[i], this.tz[i] - this.pz[i]), 0);
    this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
    this.peds.setMatrixAt(i, this.dummy.matrix);
  }

  private pickTarget(i: number) {
    const r = Math.random();
    if (r < 0.55) { const t = TRUCKS[(Math.random() * TRUCKS.length) | 0]; this.tx[i] = t.x + (Math.random() - 0.5) * 5; this.tz[i] = -10.5 + Math.random() * 2; }
    else if (r < 0.72) { this.tx[i] = JUDGES.x + (Math.random() - 0.5) * 6; this.tz[i] = 11.5; }
    else if (r < 0.82) { this.tx[i] = ARCH.x + (Math.random() - 0.5) * 6; this.tz[i] = 11.5; }
    else { this.tx[i] = -155 + Math.random() * 310; this.tz[i] = Math.random() < 0.5 ? -11.5 : 11.5; }
  }

  private nearestTruck(p: THREE.Vector3): number {
    let best = -1, bd = 4.2;
    for (let i = 0; i < TRUCKS.length; i++) {
      const d = Math.hypot(p.x - TRUCKS[i].x, p.z - TRUCKS[i].z);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  private startCooking(ti: number) {
    this.cooking = true; this.cookTruck = ti; this.cookIdx = 0; this.cookLeft = 300;
    this.holdT = 0; this.pick = 0; this.orders = [];
    for (let k = 0; k < 8; k++) this.orders.push((Math.random() * 4) | 0);
    this.game.bus.emit('toast', { big: 'COOKING SHIFT', small: `${KIND_LABEL[TRUCKS[ti].kind]} - 8 orders, 5 minutes. A/D pick, hold E to cook` });
  }

  private endCooking(ok: boolean) {
    this.cooking = false; this.holdT = 0;
    if (ok) {
      const pay = 150 + Math.floor(Math.random() * 201);
      this.shifts++;
      this.game.bus.emit('cash', { amount: pay, reason: 'food championship shift' });
      this.game.bus.emit('toast', { big: 'CHAMPION COOK!', small: `All 8 orders served - +${pay} dollars` });
    } else this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: 'The queue walked away - time ran out' });
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    this.open = g.gfx.timeOfDay >= OPEN_H && g.gfx.timeOfDay < CLOSE_H;
    const near = Math.hypot(p.x, p.z) < MAX_DIST;
    this.visible = this.open && near;
    this.root.visible = this.visible;
    if (!this.visible) {
      if (this.cooking || this.dueling) { this.cooking = false; this.dueling = false; this.holdT = 0; }
      this.hint.style.opacity = '0'; return;
    }
    // Peds: walk to targets, pause to browse / queue, bob while moving.
    for (let i = 0; i < PEDS; i++) {
      if (this.wait[i] > 0) {
        this.wait[i] -= dt;
        if (this.wait[i] <= 0) this.pickTarget(i);
        this.dummy.position.set(this.px[i], Math.sin(g.time * 2 + this.phase[i]) * 0.02, this.pz[i]);
        this.dummy.rotation.set(0, Math.atan2(this.tx[i] - this.px[i], this.tz[i] - this.pz[i]), 0);
      } else {
        const dx = this.tx[i] - this.px[i], dz = this.tz[i] - this.pz[i], d = Math.hypot(dx, dz);
        if (d < 0.4) this.wait[i] = 2 + Math.random() * 5;
        else {
          const sp = 1.0 + (i % 4) * 0.18;
          this.px[i] += (dx / d) * sp * dt; this.pz[i] += (dz / d) * sp * dt;
          this.dummy.position.set(this.px[i], Math.abs(Math.sin(g.time * 6 + this.phase[i])) * 0.05, this.pz[i]);
          this.dummy.rotation.set(0, Math.atan2(dx, dz), 0);
        }
      }
      this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.peds.setMatrixAt(i, this.dummy.matrix);
    }
    this.peds.instanceMatrix.needsUpdate = true;

    let text = '';
    const atJudges = Math.hypot(p.x - JUDGES.x, p.z - JUDGES.z) < 3.6;
    const atArch = Math.hypot(p.x - ARCH.x, p.z - ARCH.z) < 3.6;
    if (!g.player.vehicle) {
      if (this.cooking) {
        const t = TRUCKS[this.cookTruck];
        this.cookLeft -= dt;
        this.game.frameBlips.push({ x: t.x, z: t.z, color: '#ffd23e' });
        if (this.cookLeft <= 0) { this.endCooking(false); text = ''; }
        else if (Math.hypot(p.x - t.x, p.z - t.z) < 4.6) {
          if (g.input.pressed('KeyA')) this.pick = (this.pick + INGREDIENTS[t.kind].length - 1) % INGREDIENTS[t.kind].length;
          if (g.input.pressed('KeyD')) this.pick = (this.pick + 1) % INGREDIENTS[t.kind].length;
          text = `ORDER ${this.cookIdx + 1}/8 ${KIND_LABEL[t.kind]} needs ${INGREDIENTS[t.kind][this.orders[this.cookIdx]]} - pick ${INGREDIENTS[t.kind][this.pick]} - HOLD E ${this.holdT.toFixed(1)}/2.0s - ${Math.ceil(this.cookLeft)}s`;
          if (g.input.down('KeyE')) {
            this.holdT += dt;
            if (this.holdT >= 2) {
              if (this.pick === this.orders[this.cookIdx]) {
                this.holdT = 0; this.pick = 0; this.cookIdx++;
                g.bus.emit('toast', { big: 'ORDER SERVED', small: this.cookIdx < 8 ? `Next order ${this.cookIdx + 1} of 8` : 'Last order!' });
                if (this.cookIdx >= 8) this.endCooking(true);
              } else {
                this.holdT = 0; g.shake += 0.02;
                g.bus.emit('toast', { big: 'WRONG INGREDIENT', small: `${INGREDIENTS[t.kind][this.pick]} is not it - order reset, try again` });
              }
            }
          } else this.holdT = Math.max(0, this.holdT - dt * 2);
        } else { this.holdT = 0; text = `COOKING - order ${this.cookIdx + 1}/8 at the ${KIND_LABEL[t.kind]} truck - ${Math.ceil(this.cookLeft)}s left`; }
      } else if (this.dueling) {
        this.duelLeft -= dt;
        this.duelPhase += dt * 0.85; if (this.duelPhase > 1) this.duelPhase -= 1;
        const zone = this.duelPhase >= 0.42 && this.duelPhase <= 0.58;
        if (this.duelLeft <= 0) {
          this.dueling = false;
          g.bus.emit('toast', { big: 'DUEL LOST', small: 'The rival chef keeps the crown' });
        } else if (Math.hypot(p.x - ARCH.x, p.z - ARCH.z) < 4.5) {
          text = `CHEF DUEL ${this.duelHits}/3 - marker ${Math.round(this.duelPhase * 100)}${zone ? ' - IN THE GREEN: PRESS E!' : ''} - ${Math.ceil(this.duelLeft)}s`;
          if (g.input.pressed('KeyE')) {
            if (zone) {
              this.duelHits++;
              if (this.duelHits >= 3) {
                this.dueling = false; this.duelsWon++;
                g.bus.emit('cash', { amount: 50, reason: 'chef duel' });
                g.bus.emit('toast', { big: 'CHAMPION!', small: 'You beat the rival chef - +50 dollars' });
              }
            } else if (++this.duelMisses >= 3) {
              this.dueling = false;
              g.bus.emit('toast', { big: 'DUEL LOST', small: 'Too many misses - wait for the green' });
            }
          }
        } else { this.dueling = false; text = ''; }
      } else {
        const ti = this.nearestTruck(p);
        if (atJudges) text = g.time < this.tasteCdUntil ? 'Judges tasting - come back in a moment' : 'E - Judges tasting - 5 dollars, +20 HP';
        else if (atArch) text = 'E - Winners arch duel - 3 green hits pay 50 dollars';
        else if (ti >= 0) text = `E - ${KIND_LABEL[TRUCKS[ti].kind]} truck cooking shift - 8 orders, 5 minutes, 150-350 dollars`;
        if (g.input.pressed('KeyE')) {
          if (atJudges) {
            if (g.time < this.tasteCdUntil) g.bus.emit('toast', { big: 'TASTING', small: 'The judges are still chewing - 30 s cooldown' });
            else if (g.player.cash < 5) g.bus.emit('toast', { big: 'TASTING', small: '5 dollars a plate' });
            else {
              g.bus.emit('cash', { amount: -5, reason: 'judges tasting' });
              g.player.health = Math.min(100, g.player.health + 20);
              this.tasteCdUntil = g.time + 30;
              g.bus.emit('toast', { big: 'JUDGES TASTING', small: 'Five-star plate, chef-kissed - +20 HP' });
            }
          } else if (atArch) { this.dueling = true; this.duelHits = 0; this.duelMisses = 0; this.duelPhase = 0; this.duelLeft = 30; }
          else if (ti >= 0) this.startCooking(ti);
        }
      }
    }
    if (this.hint.textContent !== text) this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }
}
