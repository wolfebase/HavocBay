/**
 * S38 — The city cats. 36 cats in 8 colonies (Central Park, pier, Rust Docks,
 * Neon Strip alleys, a Palm Flats terrace, aquarium car park, Isla Fortuna
 * fort, farm yard) as ONE InstancedMesh with per-instance coat colours,
 * plus one InstancedMesh of collars for the 6 befriendable cats and one
 * merged props mesh (food bowls + terrace deck). Routines follow the hour:
 * dawn hunting, midday basking, dusk grooming in pairs, night patrols.
 * Press E near a collared cat (on foot, 5 dollars) to befriend it: it
 * follows within 4 m for 5 real minutes, heals 5 HP after sitting beside
 * you (once per 2 min) and meows (bus 'bark', kind 'meow') when wanted
 * rises. Colonies beyond 600 m are skipped. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { dress } from '../render/AnimalKit';

const MAX_DIST = 600;
const FEED_COST = 5;
const FOLLOW_SECS = 300;
const HEAL = 5, HEAL_TIME = 10, HEAL_CD = 120;
const DECK_Y = 7.5;

interface Colony { name: string; x: number; z: number; r: number; deck?: boolean; }
const COLONIES: Colony[] = [
  { name: 'Central Park', x: -41, z: -41, r: 17 },
  { name: 'The Pier', x: 262, z: 410, r: 15 },
  { name: 'Rust Docks', x: -369, z: 41, r: 16 },
  { name: 'Neon Strip alleys', x: 123, z: 123, r: 14 },
  { name: 'Palm Flats terrace', x: 41, z: 41, r: 7, deck: true },
  { name: 'Aquarium car park', x: 205, z: 369, r: 13 },
  { name: 'Fort Esperanza', x: -432, z: 1862, r: 15 },
  { name: 'Larkin Farm', x: 1006, z: -420, r: 15 },
];
const COUNTS = [5, 4, 5, 4, 4, 4, 5, 5]; // 36
const COATS = [0x2b2b30, 0xe8e0cc, 0xd98a3a, 0x8a6a4a, 0x6a7a8a, 0xc8c8c8, 0x3a4a3a, 0xb85a4a, 0xe8b13a, 0x4a3a55, 0x9a9aa0, 0xd8c8b8];

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

/** Low-poly cat, +Z forward: body, head, ears, legs, curled tail. Coat comes from instanceColor. */
function catGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(0.16, 10, 8); body.scale(0.9, 0.85, 1.6); body.translate(0, 0.17, 0);
  parts.push(tint(flat(body), 0xffffff));
  const head = new THREE.SphereGeometry(0.11, 10, 8); head.translate(0, 0.31, 0.28);
  parts.push(tint(flat(head), 0xf2f2f2));
  const snout = new THREE.BoxGeometry(0.1, 0.06, 0.1); snout.translate(0, 0.28, 0.4);
  parts.push(tint(flat(snout), 0xd8d0c0));
  for (const s of [-1, 1]) {
    const ear = new THREE.ConeGeometry(0.045, 0.1, 6); ear.translate(s * 0.07, 0.42, 0.26);
    parts.push(tint(flat(ear), 0xe8e8e8));
    const eye = new THREE.SphereGeometry(0.018, 6, 5); eye.translate(s * 0.045, 0.33, 0.37);
    parts.push(tint(flat(eye), 0x111111));
    for (const zz of [0.12, -0.12]) {
      const leg = new THREE.CylinderGeometry(0.032, 0.028, 0.17, 6); leg.translate(s * 0.07, 0.085, zz);
      parts.push(tint(flat(leg), 0xf0f0f0));
    }
  }
  // tail: two segments curling up behind the body
  const t1 = new THREE.CylinderGeometry(0.028, 0.034, 0.18, 6); t1.rotateX(1.15); t1.translate(0, 0.22, -0.3);
  parts.push(tint(flat(t1), 0xf0f0f0));
  const t2 = new THREE.CylinderGeometry(0.02, 0.028, 0.16, 6); t2.rotateX(0.35); t2.translate(0, 0.34, -0.36);
  parts.push(tint(flat(t2), 0xf0f0f0));
  return mergeGeometries(parts, false)!;
}
function collarGeometry(): THREE.BufferGeometry {
  const band = new THREE.BoxGeometry(0.17, 0.045, 0.1); band.translate(0, 0.24, 0.22);
  const bell = new THREE.SphereGeometry(0.035, 8, 6); bell.translate(0, 0.2, 0.28);
  return mergeGeometries([tint(flat(band), 0xff3030), tint(flat(bell), 0xffd76a)], false)!;
}
function propTint(g: THREE.BufferGeometry, hex: number) { return tint(flat(g), hex); }

export class Cats implements System {
  readonly position = new THREE.Vector3(-41, 0.18, -41);
  private mesh!: THREE.InstancedMesh;
  private collars!: THREE.InstancedMesh;
  private props!: THREE.Mesh;
  private hint: HTMLDivElement;
  private colonyOf = new Uint8Array(36);
  private homeX = new Float32Array(36); private homeZ = new Float32Array(36);
  private x = new Float32Array(36); private z = new Float32Array(36);
  private yaw = new Float32Array(36); private phase = new Float32Array(36);
  private scale = new Float32Array(36); private wait = new Float32Array(36);
  private tx = new Float32Array(36); private tz = new Float32Array(36);
  private speed = new Float32Array(36); private moving = new Float32Array(36);
  private mode = new Uint8Array(36); // 0 idle, 1 move, 2 pounce, 3 groom
  private collared: number[] = [];
  private befriended = -1; private followUntil = 0; private sitTime = 0; private healReadyAt = 0;
  private meowCd = 0; private lastWanted = 0; private announced = false;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).cats = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);

    const rng = mulberry32(3838);
    const geo = catGeometry();
    this.mesh = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.02 }), 36);
    this.mesh.name = 'city-cats'; this.mesh.frustumCulled = false; this.mesh.visible = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    let idx = 0;
    for (let c = 0; c < COLONIES.length; c++) {
      const col = COLONIES[c];
      for (let k = 0; k < COUNTS[c]; k++, idx++) {
        const a = rng() * Math.PI * 2, r = rng() * col.r * 0.55;
        this.colonyOf[idx] = c;
        this.homeX[idx] = col.x + Math.cos(a) * r; this.homeZ[idx] = col.z + Math.sin(a) * r;
        this.x[idx] = this.homeX[idx]; this.z[idx] = this.homeZ[idx];
        this.yaw[idx] = rng() * Math.PI * 2; this.phase[idx] = rng() * Math.PI * 2;
        this.scale[idx] = 0.85 + rng() * 0.3;
        this.wait[idx] = rng() * 4; this.speed[idx] = 1.1;
        this.tmp.setHex(COATS[Math.floor(rng() * COATS.length)]);
        this.mesh.setColorAt(idx, this.tmp);
        this.place(idx, 0, 0, this.scale[idx]);
      }
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.mesh);

    // one collared cat per colony for the first six colonies
    for (let c = 0; c < 6; c++) this.collared.push(c === 0 ? 0 : this.firstOf(c));
    this.collars = new THREE.InstancedMesh(collarGeometry(), mats.std({ vertexColors: true, roughness: 0.5 }), this.collared.length);
    this.collars.name = 'cat-collars'; this.collars.frustumCulled = false; this.collars.visible = false;
    this.collars.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    game.gfx.scene.add(this.collars);
    dress(this.mesh, 'cat', { trial: true, owner: this.mesh, scale: 1.1, also: [this.collars] });
    this.buildProps();
    game.bus.on('wantedChanged', (e) => {
      if (e.level > this.lastWanted && this.befriended >= 0 && this.game.time < this.followUntil) this.meow();
      this.lastWanted = e.level;
    });
  }

  private firstOf(colony: number): number {
    for (let i = 0; i < 36; i++) if (this.colonyOf[i] === colony) return i;
    return 0;
  }
  private ground(x: number, z: number, colony: number): number {
    if (COLONIES[colony].deck) return DECK_Y;
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.18;
  }
  private buildProps() {
    const parts: THREE.BufferGeometry[] = [];
    for (const col of COLONIES) {
      const bowl = new THREE.CylinderGeometry(0.24, 0.18, 0.09, 10);
      const y = col.deck ? DECK_Y + 0.07 : this.ground(col.x + 2.5, col.z + 1.5, COLONIES.indexOf(col)) + 0.05;
      bowl.translate(col.x + 2.5, y, col.z + 1.5);
      parts.push(propTint(bowl, 0x3a7ab8));
    }
    const deck = new THREE.BoxGeometry(18, 0.4, 14); deck.translate(41, DECK_Y - 0.2, 41);
    parts.push(propTint(deck, 0x9a8a6a));
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const p = new THREE.BoxGeometry(0.5, DECK_Y, 0.5); p.translate(41 + sx * 8, DECK_Y / 2, 41 + sz * 6);
      parts.push(propTint(p, 0x6a5a42));
    }
    for (const [w, d, x, z] of [[18.4, 0.35, 41, 34.1], [18.4, 0.35, 41, 47.9], [0.35, 14.4, 32.1, 41], [0.35, 14.4, 49.9, 41]] as [number, number, number, number][]) {
      const par = new THREE.BoxGeometry(w, 0.35, d); par.translate(x, DECK_Y + 0.35, z);
      parts.push(propTint(par, 0xc8b890));
    }
    this.props = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.9 }));
    this.props.name = 'cat-props'; this.props.frustumCulled = false; this.props.visible = false;
    this.game.gfx.scene.add(this.props);
  }
  private place(i: number, pitch: number, roll: number, s: number) {
    const c = this.colonyOf[i];
    this.euler.set(pitch, this.yaw[i], roll, 'YXZ');
    this.quat.setFromEuler(this.euler);
    this.pos.set(this.x[i], this.ground(this.x[i], this.z[i], c) + 0.02, this.z[i]);
    this.scl.set(s, s, s);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.mesh.setMatrixAt(i, this.mat);
  }
  debug() {
    return {
      active: this.mesh.visible, visible: this.mesh.visible,
      cats: 36, colonies: COLONIES.length, collared: this.collared.length,
      befriended: this.befriended >= 0 && this.game.time < this.followUntil,
      befriendedIndex: this.befriended, following: this.befriended >= 0 && this.game.time < this.followUntil,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }
  private meow() {
    if (this.meowCd > 0) return;
    this.meowCd = 3;
    const i = this.befriended;
    this.game.bus.emit('bark', { text: 'MEOW!', position: new THREE.Vector3(this.x[i], this.ground(this.x[i], this.z[i], this.colonyOf[i]) + 0.4, this.z[i]), kind: 'meow' });
  }
  private pickTarget(i: number, t: number) {
    const c = this.colonyOf[i], col = COLONIES[c], tod = this.game.gfx.timeOfDay;
    this.mode[i] = 1;
    if (tod >= 5 && tod < 8) { // dawn hunt: run at a spot in the colony, pounce
      const a = Math.random() * Math.PI * 2, r = 3 + Math.random() * 9;
      this.tx[i] = col.x + Math.cos(a) * Math.min(r, col.r); this.tz[i] = col.z + Math.sin(a) * Math.min(r, col.r);
      this.speed[i] = 2.4;
    } else if (tod >= 9 && tod < 17) { // midday bask: mostly stay, short shuffle
      if (Math.random() < 0.45) { this.mode[i] = 0; this.wait[i] = 4 + Math.random() * 6; return; }
      this.tx[i] = this.homeX[i] + (Math.random() - 0.5) * 3; this.tz[i] = this.homeZ[i] + (Math.random() - 0.5) * 3;
      this.speed[i] = 0.7;
    } else if (tod >= 17 && tod < 20) { // dusk grooming: head to the paired cat
      const j = i + 1;
      if (j < 36 && this.colonyOf[j] === c) {
        this.tx[i] = this.x[j] + Math.sin(t * 0.4 + i) * 1.2; this.tz[i] = this.z[j] + Math.cos(t * 0.4 + i) * 1.2;
        this.speed[i] = 1.2;
      } else { this.mode[i] = 0; this.wait[i] = 3 + Math.random() * 4; return; }
    } else { // night patrol
      const a = Math.random() * Math.PI * 2, r = Math.random() * col.r;
      this.tx[i] = col.x + Math.cos(a) * r; this.tz[i] = col.z + Math.sin(a) * r;
      this.speed[i] = 1.7;
    }
    if (col.deck) { this.tx[i] = THREE.MathUtils.clamp(this.tx[i], 34, 48); this.tz[i] = THREE.MathUtils.clamp(this.tz[i], 36, 46); }
    this.wait[i] = 0;
  }
  private feed(i: number) {
    if (this.game.player.cash < FEED_COST) { this.game.bus.emit('toast', { big: 'COLONY BOWL', small: `Feeding costs ${FEED_COST} dollars` }); return; }
    this.befriended = i; this.followUntil = this.game.time + FOLLOW_SECS; this.sitTime = 0;
    this.game.bus.emit('cash', { amount: -FEED_COST, reason: 'cat food' });
    this.game.bus.emit('toast', { big: 'NEW FRIEND', small: 'The collared cat follows you for 5 minutes — it heals you beside you' });
    this.meow();
  }
  update(dt: number) {
    if (dt <= 0) return;
    this.meowCd = Math.max(0, this.meowCd - dt);
    const p = this.game.player.position, t = this.game.time;
    let nearest = Infinity;
    for (const col of COLONIES) nearest = Math.min(nearest, Math.hypot(p.x - col.x, p.z - col.z));
    this.mesh.visible = this.collars.visible = this.props.visible = nearest <= MAX_DIST;
    if (!this.mesh.visible) { this.hint.style.opacity = '0'; return; }
    if (!this.announced) {
      this.announced = true;
      this.game.bus.emit('toast', { big: 'HAVOC BAY CATS', small: 'Collared cats love a bowl of fish — press E near one' });
    }
    let anyNear = false;
    for (let i = 0; i < 36; i++) {
      const col = COLONIES[this.colonyOf[i]];
      const isFriend = i === this.befriended && t < this.followUntil;
      if (!isFriend && Math.hypot(p.x - col.x, p.z - col.z) > MAX_DIST) continue; // skip far colonies (befriended cats travel with you)
      anyNear = true;
      if (isFriend) {
        // follow within 4 m, behind the player
        this.tx[i] = p.x - Math.sin(this.game.player.facing) * 4;
        this.tz[i] = p.z - Math.cos(this.game.player.facing) * 4;
        const d = Math.hypot(this.tx[i] - this.x[i], this.tz[i] - this.z[i]);
        const sp = d > 6 ? 6.5 : d > 4.4 ? 4 : 0;
        if (sp > 0) this.move(i, sp, dt, t); else this.moving[i] = 0;
        if (!this.game.player.vehicle && Math.hypot(p.x - this.x[i], p.z - this.z[i]) < 2.2 && this.game.player.health < 100 && t >= this.healReadyAt) {
          this.sitTime += dt;
          if (this.sitTime >= HEAL_TIME) {
            this.sitTime = 0; this.healReadyAt = t + HEAL_CD;
            this.game.player.health = Math.min(100, this.game.player.health + HEAL);
            this.game.bus.emit('toast', { big: 'CAT SITS BESIDE YOU', small: `+${HEAL} health` });
          }
        } else this.sitTime = 0;
        this.place(i, this.moving[i] > 0.4 ? Math.abs(Math.sin(t * 9 + this.phase[i])) * 0.06 : Math.sin(t * 2.2 + this.phase[i]) * 0.03, 0, this.scale[i]);
        continue;
      }
      if (t >= this.followUntil && i === this.befriended) this.befriended = -1;
      if (this.mode[i] === 0) {
        this.wait[i] -= dt;
        // flee from a close player / fast car
        let flee = Math.hypot(p.x - this.x[i], p.z - this.z[i]) < 2.2 && !this.game.player.vehicle;
        if (!flee) for (const v of this.game.vehicles) {
          if (!v.destroyed && Math.abs(v.speed) > 8 && Math.hypot(v.position.x - this.x[i], v.position.z - this.z[i]) < 3) { flee = true; break; }
        }
        if (flee) {
          const a = Math.atan2(this.z[i] - p.z, this.x[i] - p.x);
          this.tx[i] = this.x[i] + Math.cos(a) * 5; this.tz[i] = this.z[i] + Math.sin(a) * 5;
          this.speed[i] = 3.4; this.mode[i] = 1;
        } else if (this.wait[i] <= 0) this.pickTarget(i, t);
        const pitch = Math.sin(t * 1.8 + this.phase[i]) > 0.93 ? -0.35 : 0; // head-down sniff / groom bob
        const roll = Math.sin(t * 0.9 + this.phase[i] * 2) * 0.09; // tail-flick sway
        this.place(i, pitch, roll, this.scale[i]);
        continue;
      }
      if (this.mode[i] === 2) { // pounce
        this.wait[i] -= dt;
        this.place(i, this.wait[i] > 0.3 ? -0.55 : 0.3, 0, this.scale[i]);
        if (this.wait[i] <= 0) { this.mode[i] = 0; this.wait[i] = 2 + Math.random() * 4; }
        continue;
      }
      const dist = Math.hypot(this.tx[i] - this.x[i], this.tz[i] - this.z[i]);
      if (dist < 0.5) {
        this.moving[i] = 0;
        if (this.mode[i] === 1 && this.speed[i] > 2.2) { this.mode[i] = 2; this.wait[i] = 0.6; } // arrived at a hunt target
        else { this.mode[i] = 0; this.wait[i] = 2 + Math.random() * 5; }
        this.place(i, 0, 0, this.scale[i]);
        continue;
      }
      this.move(i, this.speed[i], dt, t);
      this.place(i, this.moving[i] > 0.4 ? Math.abs(Math.sin(t * 8 + this.phase[i])) * 0.07 : 0, 0, this.scale[i]);
    }
    void anyNear;
    if (this.befriended >= 0 && t < this.followUntil) this.position.set(this.x[this.befriended], this.ground(this.x[this.befriended], this.z[this.befriended], this.colonyOf[this.befriended]), this.z[this.befriended]);
    else this.position.set(p.x, p.y, p.z);
    this.mesh.instanceMatrix.needsUpdate = true;
    // collars track their cats (hidden when the colony is far)
    for (let k = 0; k < this.collared.length; k++) {
      const i = this.collared[k], c = this.colonyOf[i];
      if (Math.hypot(p.x - COLONIES[c].x, p.z - COLONIES[c].z) > MAX_DIST && i !== this.befriended) { this.scl.set(0, 0, 0); }
      else { this.euler.set(0, this.yaw[i], 0, 'YXZ'); this.quat.setFromEuler(this.euler); this.scl.set(this.scale[i], this.scale[i], this.scale[i]); }
      this.pos.set(this.x[i], this.ground(this.x[i], this.z[i], c) + 0.02, this.z[i]);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.collars.setMatrixAt(k, this.mat);
    }
    this.collars.instanceMatrix.needsUpdate = true;
    // E hint + feeding, on foot near a collared cat
    let action = '', near = -1, nd = 3.5;
    if (!this.game.player.vehicle) for (const i of this.collared) {
      const d = Math.hypot(p.x - this.x[i], p.z - this.z[i]);
      if (d < nd) { nd = d; near = i; }
    }
    if (near >= 0 && near !== this.befriended) action = `E — Feed the collared cat · ${FEED_COST} dollars`;
    else if (this.befriended >= 0 && t < this.followUntil) action = 'Your cat friend is following you';
    this.hint.textContent = action;
    this.hint.style.opacity = action ? '1' : '0';
    if (near >= 0 && near !== this.befriended && this.game.input.pressed('KeyE') && !this.game.player.vehicle) this.feed(near);
  }
  private move(i: number, speed: number, dt: number, t: number) {
    void t;
    const dx = this.tx[i] - this.x[i], dz = this.tz[i] - this.z[i], d = Math.hypot(dx, dz) || 1;
    const step = Math.min(d, speed * dt);
    this.x[i] += (dx / d) * step; this.z[i] += (dz / d) * step;
    this.moving[i] = speed;
    const want = Math.atan2(dx, dz);
    let dy = want - this.yaw[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.yaw[i] += dy * Math.min(1, 8 * dt);
  }
}
