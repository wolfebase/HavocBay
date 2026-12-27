/**
 * S352 — The underwater post office. A seabed sorting office at
 * (320, -10, 760) reached from a surface buoy at (262, 2, 640):
 * 4 post boxes, a sorting table, 2 dolphin couriers on parcel loops,
 * 6 sealed parcels and one InstancedMesh reef of coral and kelp.
 * Press E at the buoy (08:00-18:00, 15 dollars) for a dive pass, then
 * swim down, pick up each parcel in order, A/D to pick its post box and
 * hold E for 2 s at the right box. A wrong box resets that delivery.
 * Completing all 6 pays 200-450 dollars; a post-box stamp costs
 * 5 dollars and restores 10 HP once per in-game day.
 * Draws: one merged kit, one reef InstancedMesh, one dolphin
 * InstancedMesh, one parcel InstancedMesh, one Points glow pool.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const OFFICE = { x: 320, y: -10, z: 760 };
const BUOY = { x: 262, y: 2, z: 640 };
const START = 8, END = 18;
const MAX_DIST = 600;
const PARCELS = 6;
const HOLD_TIME = 2;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

const PARCEL_SPOTS: [number, number][] = [
  [-6, -4], [5, -5], [-7, 4], [6, 4], [0, -8], [0, 8],
];

export class UnderwaterPost implements System {
  private group = new THREE.Group();
  private kit!: THREE.Mesh;
  private reef!: THREE.InstancedMesh;
  private dolphins!: THREE.InstancedMesh;
  private parcels!: THREE.InstancedMesh;
  private glows!: THREE.Points;
  private gGeo = new THREE.BufferGeometry();
  private gPos = new Float32Array(12 * 3);
  private gMat!: THREE.ShaderMaterial;
  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private pos = new THREE.Vector3();
  private scl = new THREE.Vector3();
  private tmp = new THREE.Vector3();
  private tmpCol = new THREE.Color();
  private wasActive = false;
  private announced = false;
  private passUntil = -1;
  private passStart = 0;
  private delivered = 0;
  private carrying = -1; // parcel index being carried, -1 none
  private holdT = 0;
  private selectedBox = 0;
  private parcelBox: number[] = [0, 1, 2, 3, 0, 1];
  private stampDay = -1;
  private daySeq = 0;
  private prevTod = 0;
  private minDist = Infinity;
  private phase = 0;

  constructor(private game: Game) {
    (game as any).underwaterPost = this;
    this.buildKit();
    this.buildReef();
    this.buildDolphins();
    this.buildParcels();
    this.buildGlows();
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const y = OFFICE.y;
    // Seabed platform + sorting table.
    parts.push(tint(new THREE.BoxGeometry(22, 0.6, 16).translate(OFFICE.x, y + 0.3, OFFICE.z), 0x6a5a44));
    parts.push(tint(new THREE.BoxGeometry(22.6, 0.15, 16.6).translate(OFFICE.x, y + 0.65, OFFICE.z), 0x9a8468));
    parts.push(tint(new THREE.BoxGeometry(5, 0.9, 1.4).translate(OFFICE.x, y + 1.1, OFFICE.z - 3), 0x7a5230));
    parts.push(tint(new THREE.BoxGeometry(5.4, 0.12, 1.8).translate(OFFICE.x, y + 1.6, OFFICE.z - 3), 0xb88a50));
    for (const dx of [-2.2, 2.2]) for (const dz of [-0.6, 0.6])
      parts.push(tint(new THREE.BoxGeometry(0.18, 1.0, 0.18).translate(OFFICE.x + dx, y + 1.05, OFFICE.z - 3 + dz), 0x4a3220));
    // 4 post boxes along the south wall, numbered by position.
    for (let i = 0; i < 4; i++) {
      const bx = OFFICE.x - 7.5 + i * 5;
      parts.push(tint(new THREE.BoxGeometry(1.8, 2.4, 1.0).translate(bx, y + 1.5, OFFICE.z + 6.5), i === 0 ? 0xc2262c : i === 1 ? 0x2e6ac2 : i === 2 ? 0x2e9e5b : 0xe8a020));
      parts.push(tint(new THREE.BoxGeometry(1.9, 0.25, 1.1).translate(bx, y + 2.8, OFFICE.z + 6.5), 0xffd23e));
      parts.push(tint(new THREE.BoxGeometry(1.2, 0.5, 0.1).translate(bx, y + 2.1, OFFICE.z + 6.05), 0xffe9b0));
    }
    // Back wall, roof ring and sign board.
    parts.push(tint(new THREE.BoxGeometry(22, 4, 0.5).translate(OFFICE.x, y + 2.2, OFFICE.z - 7), 0x5a6a78));
    parts.push(tint(new THREE.BoxGeometry(22, 0.4, 16).translate(OFFICE.x, y + 4.3, OFFICE.z), 0x3a4a58));
    parts.push(tint(new THREE.BoxGeometry(6, 1.2, 0.15).translate(OFFICE.x, y + 3.2, OFFICE.z - 6.7), 0xffd23e));
    // Surface buoy mast (visible from the air).
    parts.push(tint(new THREE.CylinderGeometry(0.15, 0.2, 3, 8).translate(BUOY.x, BUOY.y + 1.5, BUOY.z), 0xc2262c));
    parts.push(tint(new THREE.SphereGeometry(0.55, 10, 8).translate(BUOY.x, BUOY.y + 3.2, BUOY.z), 0xffd23e));
    parts.push(tint(new THREE.TorusGeometry(1.1, 0.12, 6, 20).rotateX(Math.PI / 2).translate(BUOY.x, BUOY.y + 0.3, BUOY.z), 0xffe9b0));
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({vertexColors: true, roughness: 0.85, metalness: 0.08 }));
    this.kit.name = 'underwater-post-kit';
    this.kit.frustumCulled = false;
    this.group.add(this.kit);
  }

  private buildReef() {
    // One merged coral/kelp frond: branching cones + a tall kelp blade.
    const parts: THREE.BufferGeometry[] = [];
    parts.push(tint(new THREE.ConeGeometry(0.35, 1.6, 7).translate(0, 0.8, 0), 0xff6a8a));
    for (const [dx, dz, h] of [[-0.5, 0.2, 1.2], [0.5, -0.2, 1.4], [0.1, 0.4, 1.0]] as const) {
      const c = new THREE.ConeGeometry(0.24, h, 6); c.translate(dx, h / 2, dz); parts.push(tint(c, 0xff9a5a));
    }
    const blade = new THREE.BoxGeometry(0.18, 3.2, 0.05); blade.translate(0.7, 1.6, 0); parts.push(tint(blade, 0x2e9e5b));
    const geo = mergeGeometries(parts, false)!;
    const mat = mats.std({vertexColors: true, roughness: 0.7, metalness: 0.05 });
    this.reef = new THREE.InstancedMesh(geo, mat, 64);
    this.reef.name = 'underwater-post-reef';
    this.reef.frustumCulled = false;
    let seed = 90210;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let i = 0; i < 64; i++) {
      const a = rnd() * Math.PI * 2, r = 12 + rnd() * 16;
      const x = OFFICE.x + Math.cos(a) * r, z = OFFICE.z + Math.sin(a) * r * 0.8;
      this.euler.set((rnd() - 0.5) * 0.3, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.3);
      this.quat.setFromEuler(this.euler);
      const s = 0.8 + rnd() * 1.6;
      this.scl.set(s, s, s);
      this.mat.compose(this.pos.set(x, OFFICE.y + 0.6, z), this.quat, this.scl);
      this.reef.setMatrixAt(i, this.mat);
      this.tmpCol.setHSL(0.85 + rnd() * 0.2, 0.7, 0.55);
      this.reef.setColorAt(i, this.tmpCol);
    }
    if (this.reef.instanceColor) this.reef.instanceColor.needsUpdate = true;
    this.group.add(this.reef);
  }

  private buildDolphins() {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.CapsuleGeometry(0.45, 1.8, 4, 8); body.rotateX(Math.PI / 2);
    parts.push(tint(body, 0x7ab8d8));
    const tail = new THREE.BoxGeometry(0.9, 0.12, 0.5); tail.translate(0, 0.15, -1.35); parts.push(tint(tail, 0x4a90b8));
    const fin = new THREE.BoxGeometry(0.12, 0.5, 0.35); fin.translate(0, 0.55, -0.1); parts.push(tint(fin, 0x4a90b8));
    const geo = mergeGeometries(parts, false)!;
    this.dolphins = new THREE.InstancedMesh(geo, mats.std({vertexColors: true, roughness: 0.5, metalness: 0.1 }), 2);
    this.dolphins.name = 'underwater-post-dolphins';
    this.dolphins.frustumCulled = false;
    this.dolphins.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.dolphins);
  }

  private buildParcels() {
    const geo = new THREE.BoxGeometry(1.1, 0.8, 0.7);
    const mat = mats.std({color: 0xd8a84a, roughness: 0.7, emissive: 0x664400, emissiveIntensity: 0.8 });
    this.parcels = new THREE.InstancedMesh(geo, mat, PARCELS);
    this.parcels.name = 'underwater-post-parcels';
    this.parcels.frustumCulled = false;
    this.parcels.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < PARCELS; i++) this.hideParcel(i);
    this.group.add(this.parcels);
  }

  private hideParcel(i: number) {
    this.mat.makeTranslation(0, -999, 0);
    this.parcels.setMatrixAt(i, this.mat);
    if (this.parcels.instanceMatrix) this.parcels.instanceMatrix.needsUpdate = true;
  }

  private buildGlows() {
    // Soft additive dots over the next parcel and the active box.
    this.gGeo.setAttribute('position', new THREE.BufferAttribute(this.gPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.gMat = new THREE.ShaderMaterial({
      uniforms: { uPR: { value: 1 } },
      vertexShader: /* glsl */ `
        uniform float uPR;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(26.0 * uPR * 300.0 / max(1.0, -mv.z), 2.0, 48.0);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        void main() {
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float a = smoothstep(1.0, 0.1, d) * 0.55;
          gl_FragColor = vec4(vec3(1.0, 0.85, 0.3) * 1.6, a);
        }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    });
    this.glows = new THREE.Points(this.gGeo, this.gMat);
    this.glows.name = 'underwater-post-glows';
    this.glows.frustumCulled = false;
    this.glows.renderOrder = 8;
    this.group.add(this.glows);
  }

  debug() {
    return {
      active: this.wasActive, visible: this.group.visible, parcels: PARCELS,
      delivered: this.delivered, carrying: this.carrying, pass: this.passUntil > this.game.time,
      selectedBox: this.selectedBox, tod: +this.game.gfx.timeOfDay.toFixed(2),
      playerDist: this.minDist === Infinity ? -1 : +this.minDist.toFixed(1),
    };
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, tod = g.gfx.timeOfDay, p = g.player.position;
    if (tod < this.prevTod) this.daySeq++;
    this.prevTod = tod;
    this.phase += dt;
    this.minDist = Math.hypot(p.x - OFFICE.x, p.z - OFFICE.z);
    const dBuoy = Math.hypot(p.x - BUOY.x, p.z - BUOY.z);
    const open = tod >= START && tod < END;
    if (!open || this.minDist > MAX_DIST) {
      this.wasActive = false; this.announced = false; this.group.visible = false;
      return;
    }
    if (!this.wasActive) {
      this.wasActive = true;
      if (!this.announced) {
        this.announced = true;
        g.bus.emit('toast', { big: 'UNDERWATER POST OFFICE', small: 'Surface buoy at the pier - dive pass, 15 dollars' });
      }
    }
    this.group.visible = true;

    // Buoy: buy a dive pass (surface only).
    const say = (g as any).interact;
    if (dBuoy < 6 && p.y > -2 && this.passUntil <= g.time) say?.line?.('Dive pass, 15 dollars');
    if (dBuoy < 6 && p.y > -2 && g.input.pressed('KeyE')) {
      if (this.passUntil > g.time) {
        g.bus.emit('toast', { big: 'DIVE PASS LIVE', small: 'Swim down to the seabed office' });
      } else if (g.player.cash < 15) {
        g.bus.emit('toast', { big: 'DIVE PASS', small: 'Costs 15 dollars' });
      } else {
        g.bus.emit('cash', { amount: -15, reason: 'Underwater dive pass' });
        this.passUntil = g.time + 300; this.passStart = g.time;
        this.delivered = 0; this.carrying = -1; this.holdT = 0;
        for (let i = 0; i < PARCELS; i++) this.parcelBox[i] = (i * 2 + 1) % 4;
        g.bus.emit('toast', { big: 'DIVE PASS!', small: 'Deliver 6 parcels in order - A/D picks a box, hold E to post' });
        this.showParcel(this.delivered);
      }
    }

    // Stamp at a post box: 5 dollars, +10 HP, once per in-game day.
    if (this.nearBox(p, 3.2) >= 0 && this.carrying < 0) say?.line?.('Buy a stamp, 5 dollars');
    if (this.nearBox(p, 3.2) >= 0 && g.input.pressed('KeyE') && this.carrying < 0) {
      if (this.stampDay === this.daySeq) {
        g.bus.emit('toast', { big: 'STAMP ALREADY BOUGHT', small: 'One stamp per day' });
      } else if (g.player.cash >= 5) {
        g.bus.emit('cash', { amount: -5, reason: 'Underwater stamp' });
        g.player.health = Math.min(g.player.health + 10, 100);
        this.stampDay = this.daySeq;
        g.bus.emit('toast', { big: 'STAMPED!', small: '+10 health' });
      } else {
        g.bus.emit('toast', { big: 'STAMP', small: 'Costs 5 dollars' });
      }
    }

    // Parcels: pick up the next one, then post it at the right box.
    if (this.passUntil > g.time) {
      const next = this.delivered;
      if (this.carrying < 0 && next < PARCELS) {
        const sp = this.parcelSpot(next);
        const at = Math.hypot(p.x - sp.x, p.z - sp.z) < 4 && Math.abs(p.y - (OFFICE.y + 1.2)) < 4;
        if (at) say?.line?.(`Pick up parcel ${next + 1}`);
        if (at && g.input.pressed('KeyE')) {
          this.carrying = next; this.hideParcel(next);
          g.bus.emit('toast', { big: `PARCEL ${next + 1} OF 6`, small: `A/D to pick a box, then hold E at box ${this.parcelBox[next] + 1}` });
        }
      } else if (this.carrying >= 0) {
        if (g.input.pressed('KeyA')) { this.selectedBox = (this.selectedBox + 3) % 4; g.bus.emit('toast', { big: `BOX ${this.selectedBox + 1}`, small: `Hold E at box ${this.selectedBox + 1}` }); }
        if (g.input.pressed('KeyD')) { this.selectedBox = (this.selectedBox + 1) % 4; g.bus.emit('toast', { big: `BOX ${this.selectedBox + 1}`, small: `Hold E at box ${this.selectedBox + 1}` }); }
        const near = this.nearBox(p, 4.2);
        if (near >= 0) say?.line?.(`Post the parcel in box ${near + 1}`, HOLD_TIME);
        if (near >= 0 && g.input.down('KeyE')) {
          this.holdT += dt;
          if (this.holdT >= HOLD_TIME) {
            if (near === this.parcelBox[this.carrying]) {
              this.delivered++; this.carrying = -1; this.holdT = 0;
              g.bus.emit('toast', { big: `DELIVERED ${this.delivered} OF 6`, small: this.delivered < PARCELS ? 'Next parcel is lit on the seabed' : 'All posted - payout on the way' });
              if (this.delivered < PARCELS) this.showParcel(this.delivered);
              else {
                const remain = Math.max(0, this.passUntil - g.time);
                const pay = Math.round(200 + Math.min(250, remain * 0.8));
                g.bus.emit('cash', { amount: pay, reason: 'Underwater parcel run' });
                this.passUntil = -1;
              }
            } else {
              this.holdT = 0;
              g.bus.emit('toast', { big: 'WRONG BOX', small: 'That parcel resets - pick the right one' });
              this.hideParcel(this.carrying);
              this.carrying = -1;
              this.showParcel(this.delivered);
            }
          }
        } else this.holdT = 0;
      }
    } else if (this.carrying >= 0) {
      // Pass expired mid-carry: parcel returns to its spot.
      this.carrying = -1; this.holdT = 0;
      this.showParcel(this.delivered);
      g.bus.emit('toast', { big: 'DIVE PASS ENDED', small: 'Buy another at the surface buoy' });
    }

    this.animate(dt);
  }

  private parcelSpot(i: number) {
    return { x: OFFICE.x + PARCEL_SPOTS[i][0], z: OFFICE.z + PARCEL_SPOTS[i][1] };
  }

  private showParcel(i: number) {
    const sp = this.parcelSpot(i);
    const bob = Math.sin(this.phase * 2 + i) * 0.25;
    this.euler.set(0, this.phase * 0.6 + i, 0);
    this.quat.setFromEuler(this.euler);
    this.scl.set(1, 1, 1);
    this.mat.compose(this.pos.set(sp.x, OFFICE.y + 1.3 + bob, sp.z), this.quat, this.scl);
    this.parcels.setMatrixAt(i, this.mat);
    this.parcels.instanceMatrix.needsUpdate = true;
  }

  private nearBox(p: THREE.Vector3, r: number): number {
    for (let i = 0; i < 4; i++) {
      const bx = OFFICE.x - 7.5 + i * 5;
      if (Math.hypot(p.x - bx, p.z - (OFFICE.z + 6.5)) < r && Math.abs(p.y - (OFFICE.y + 1.5)) < 4) return i;
    }
    return -1;
  }

  private animate(dt: number) {
    void dt;
    if (this.passUntil > this.game.time && this.carrying < 0 && this.delivered < PARCELS) this.showParcel(this.delivered);
    // Dolphin couriers: two offset parcel loops around the office.
    for (let d = 0; d < 2; d++) {
      const t = this.phase * 0.22 + d * Math.PI;
      this.tmp.set(
        OFFICE.x + Math.sin(t) * 16,
        OFFICE.y + 4 + Math.sin(t * 2.3 + d) * 2.5,
        OFFICE.z + Math.cos(t * 1.3) * 12,
      );
      this.pos.copy(this.tmp);
      this.euler.set(0, Math.atan2(Math.cos(t) * 16, -Math.sin(t * 1.3) * 12 * 1.3), Math.sin(t * 2.3 + d) * 0.15);
      this.quat.setFromEuler(this.euler);
      this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.dolphins.setMatrixAt(d, this.mat);
    }
    this.dolphins.instanceMatrix.needsUpdate = true;
    // Glow dots: next parcel (or carried) and the selected box.
    this.gPos.fill(-999);
    if (this.passUntil > this.game.time && this.delivered < PARCELS) {
      const sp = this.parcelSpot(this.delivered);
      this.gPos[0] = sp.x; this.gPos[1] = OFFICE.y + 2.2; this.gPos[2] = sp.z;
    }
    this.gPos[3] = OFFICE.x - 7.5 + this.selectedBox * 5;
    this.gPos[4] = OFFICE.y + 3.4;
    this.gPos[5] = OFFICE.z + 6.5;
    (this.gGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    this.gMat.uniforms.uPR.value = this.game.gfx.renderer.getPixelRatio();
  }
}
