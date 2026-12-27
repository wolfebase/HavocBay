/**
 * S162 - Canal Row houseboats. Ten houseboats moored along the south kerb of
 * the storm canal at z = -287 (hulls at z ~ -295), with a hero houseboat at
 * (0, -295) whose deck holds a walk-in galley, cabin and rail. Lit windows at
 * night, laundry lines, pets and residents on hour routines (fishermen out at
 * dawn, kids to school at 07:30, galley cooks at 17:00). Press E at the hero
 * gangplank for a 20 dollar night rental (persisted, skips 8 hours); E at the
 * deck rail for a 3 dollar fishing line (3 fish pays 60 dollars); E at a
 * neighbour's gangplank for a visit toast plus a job-site hint blip.
 * One merged kit mesh, one InstancedMesh for windows, one for residents, one
 * for pets. Skip all life updates when the player is > 600 m away.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const MAX_DIST = 600;
const RENT_COST = 20, LINE_COST = 3, FISH_PAY = 60, FISH_NEED = 3;
const KEY = 'havocbay-houseboat';
const BOATS_X: readonly number[] = [-198, -154, -110, -66, -22, 0, 44, 88, 132, 176];
const HERO = 5; // index of x = 0
const Z_BANK = -283, Z_HULL = -295;
const JOB_SITES: readonly (readonly [number, number, string])[] = [
  [-123, 41, 'Ironworks gym'], [287, 369, 'Sunset surf school'], [-287, 41, 'Tidewater fish market'],
  [369, 41, 'Moto compound'], [-205, 123, 'Tidewater supermarket'], [41, 205, 'Tidewater library'],
];
const HULL_COLOURS = [0x8a3b2e, 0x2e5f7a, 0x3f7a4a, 0xc99a2e, 0x6b4a9e, 0x2e6e6a, 0xa85a2e, 0x44506b, 0x7a3b5f, 0x4a6b2e];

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
  const n = g.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

function personGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.CylinderGeometry(0.16, 0.2, 0.95, 8); body.translate(0, 0.72, 0);
  parts.push(tint(flat(body), 0x3a6ea8));
  const head = new THREE.SphereGeometry(0.14, 10, 8); head.translate(0, 1.32, 0);
  parts.push(tint(flat(head), 0xe8b88a));
  const cap = new THREE.CylinderGeometry(0.15, 0.15, 0.07, 10); cap.translate(0, 1.44, 0);
  parts.push(tint(flat(cap), 0xd83a2e));
  const legL = new THREE.BoxGeometry(0.13, 0.35, 0.13); legL.translate(-0.09, 0.18, 0);
  parts.push(tint(flat(legL), 0x2b2b33));
  const legR = new THREE.BoxGeometry(0.13, 0.35, 0.13); legR.translate(0.09, 0.18, 0);
  parts.push(tint(flat(legR), 0x2b2b33));
  return mergeGeometries(parts, false)!;
}
function petGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.BoxGeometry(0.42, 0.22, 0.22); body.translate(0, 0.28, 0);
  parts.push(tint(flat(body), 0xc98a4a));
  const head = new THREE.BoxGeometry(0.2, 0.2, 0.2); head.translate(0, 0.38, 0.3);
  parts.push(tint(flat(head), 0xb87a3a));
  const tail = new THREE.BoxGeometry(0.06, 0.06, 0.24); tail.translate(0, 0.34, -0.3);
  parts.push(tint(flat(tail), 0xc98a4a));
  return mergeGeometries(parts, false)!;
}

export class Houseboats implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private kit!: THREE.Mesh;
  private windows!: THREE.InstancedMesh;
  private residents!: THREE.InstancedMesh;
  private pets!: THREE.InstancedMesh;
  private hint: HTMLDivElement;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();
  private winNight = false; private visible = false;
  private rented = false; private fish = 0; private fishing = false; private marker = 0; private markerDir = 1;
  private hintSite: readonly [number, number, string] | null = null; private hintUntil = 0;
  private visits = 0; private catches = 0;
  private resX = new Float32Array(12); private resZ = new Float32Array(12);
  private resTX = new Float32Array(12); private resTZ = new Float32Array(12);
  private resYaw = new Float32Array(12); private resWait = new Float32Array(12);
  private resBoat = new Uint8Array(12); private resPhase = new Float32Array(12);
  private petX = new Float32Array(8); private petZ = new Float32Array(8);
  private petYaw = new Float32Array(8); private petWait = new Float32Array(8);
  private petBoat = new Uint8Array(8);

  constructor(private game: Game) {
    (game as any).houseboats = this;
    try { this.rented = localStorage.getItem(KEY) === 'rented'; } catch { /* private mode */ }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    const rng = mulberry32(162);
    this.buildKit(rng);
    this.buildWindows(rng);
    this.buildPeople(rng);
  }

  debug() {
    return {
      active: this.visible, visible: this.kit.visible, boats: BOATS_X.length, rented: this.rented,
      fishing: this.fishing, fish: this.fish, catches: this.catches, visits: this.visits,
      hint: this.hintSite ? this.hintSite[2] : null, night: this.winNight,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private add(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number) { parts.push(tint(flat(g), hex)); }

  private buildKit(rng: () => number) {
    const parts: THREE.BufferGeometry[] = [];
    const deckY = 0.45;
    BOATS_X.forEach((bx, bi) => {
      const hero = bi === HERO, z = Z_HULL - (bi % 2) * 0.6;
      const hull = new THREE.BoxGeometry(15, 1.5, 4.6); hull.translate(bx, 0.1, z);
      this.add(parts, hull, HULL_COLOURS[bi]);
      const prow = new THREE.ConeGeometry(2.3, 2.4, 4); prow.rotateY(Math.PI / 4); prow.scale(1, 1, 0.45); prow.translate(bx + 8.1, 0.1, z);
      this.add(parts, prow, HULL_COLOURS[bi]);
      const deck = new THREE.BoxGeometry(14.6, 0.3, 4.3); deck.translate(bx, deckY - 0.15, z);
      this.add(parts, deck, 0x9a7a52);
      const cw = hero ? 9.5 : 7, cd = hero ? 3.6 : 3.2, ch = hero ? 3.1 : 2.6;
      const cabin = new THREE.BoxGeometry(cw, ch, cd); cabin.translate(bx - 1.2, deckY + ch / 2, z);
      this.add(parts, cabin, hero ? 0xf2e6c8 : 0xe8dcc0);
      const roof = new THREE.BoxGeometry(cw + 0.5, 0.18, cd + 0.5); roof.translate(bx - 1.2, deckY + ch + 0.09, z);
      this.add(parts, roof, 0x8a3b2e);
      const chim = new THREE.CylinderGeometry(0.16, 0.2, 0.8, 8); chim.translate(bx - 3.4, deckY + ch + 0.5, z - 0.8);
      this.add(parts, chim, 0x777777);
      // gangplank to the bank
      const plank = new THREE.BoxGeometry(1.15, 0.12, 5.4); plank.translate(bx, 0.28, z + 4.4);
      this.add(parts, plank, 0x6b4a2e);
      for (const s of [-0.45, 0.45]) { const post = new THREE.BoxGeometry(0.09, 1.0, 0.09); post.translate(bx + s, 0.55, z + 2.4); this.add(parts, post, 0x4a3a22); }
      // stern rail + mooring posts
      for (let i = -2; i <= 2; i++) { const r = new THREE.BoxGeometry(0.07, 0.55, 0.07); r.translate(bx + i * 3.2, deckY + 0.3, z + 2.05); this.add(parts, r, 0x4a3a22); }
      if (hero) {
        // galley counter, stove, bed, table - the walk-in heart of the boat
        const counter = new THREE.BoxGeometry(3.4, 0.9, 0.9); counter.translate(bx - 3.6, deckY + 0.45, z + 1.2);
        this.add(parts, counter, 0x5a7a52);
        const stove = new THREE.BoxGeometry(1.0, 1.0, 0.9); stove.translate(bx - 2.2, deckY + 0.5, z + 1.2);
        this.add(parts, stove, 0x333333);
        const bed = new THREE.BoxGeometry(1.9, 0.4, 2.4); bed.translate(bx - 4.0, deckY + 0.2, z - 1.0);
        this.add(parts, bed, 0x3a6ea8);
        const table = new THREE.BoxGeometry(1.5, 0.08, 1.0); table.translate(bx + 1.2, deckY + 0.8, z + 0.6);
        this.add(parts, table, 0x8a6a3a);
        for (const s of [-0.55, 0.55]) { const ch2 = new THREE.BoxGeometry(0.45, 0.55, 0.45); ch2.translate(bx + 1.2 + s, deckY + 0.28, z + 1.6); this.add(parts, ch2, 0xa83a2e); }
        const rail = new THREE.BoxGeometry(0.07, 0.5, 4.2); rail.translate(bx + 5.2, deckY + 0.75, z);
        this.add(parts, rail, 0x4a3a22);
        const rod = new THREE.CylinderGeometry(0.03, 0.03, 1.8, 6); rod.rotateZ(0.5); rod.translate(bx + 5.6, deckY + 1.2, z + 1.4);
        this.add(parts, rod, 0xd8d8d8);
        const lamp = new THREE.SphereGeometry(0.16, 8, 6); lamp.translate(bx, deckY + 2.9, z + 1.5);
        this.add(parts, lamp, 0xffd9a0);
        // fishing crate + fish barrel on the stern deck
        const crate = new THREE.BoxGeometry(0.7, 0.5, 0.7); crate.translate(bx + 4.6, deckY + 0.25, z - 1.4);
        this.add(parts, crate, 0x8a6a3a);
      } else {
        const tub = new THREE.BoxGeometry(0.8, 0.45, 0.8); tub.translate(bx + 4.9, deckY + 0.22, z - 1.2);
        this.add(parts, tub, 0x4a7a8a);
        // laundry line between two poles on some decks
        if (bi % 3 === 0) {
          for (const dx of [-2.2, 2.2]) { const p = new THREE.BoxGeometry(0.08, 1.5, 0.08); p.translate(bx + 4.6 + dx, deckY + 0.75, z - 1.4); this.add(parts, p, 0x6b4a2e); }
          for (let i = 0; i < 4; i++) { const cloth = new THREE.BoxGeometry(0.55, 0.7, 0.04); cloth.translate(bx + 2.6 + i * 1.45, deckY + 1.25, z - 1.4); this.add(parts, cloth, [0xf2f2f2, 0xd83a2e, 0x3a6ea8, 0xf2c14e][i]); }
        }
      }
    });
    // bank sign + a few mooring bollards along the kerb
    const sign = new THREE.BoxGeometry(3.2, 0.7, 0.1); sign.translate(0, 1.6, Z_BANK + 1.2); this.add(parts, sign, 0xf2c14e);
    for (const bx of [-198, -98, 2, 98, 198]) { const b = new THREE.CylinderGeometry(0.22, 0.26, 0.5, 8); b.translate(bx, 0.25, Z_BANK + 0.6); this.add(parts, b, 0x333333); }
    void rng;
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.85, flatShading: true }));
    this.kit.name = 'canal-row-houseboats'; this.kit.frustumCulled = false;
    this.game.gfx.scene.add(this.kit);
  }

  private buildWindows(rng: () => number) {
    const geo = new THREE.BoxGeometry(0.7, 0.85, 0.08);
    this.windows = new THREE.InstancedMesh(geo, mats.basic({ toneMapped: false }), 40);
    this.windows.name = 'houseboat-windows'; this.windows.frustumCulled = false;
    let idx = 0;
    BOATS_X.forEach((bx, bi) => {
      const hero = bi === HERO, z = Z_HULL - (bi % 2) * 0.6, top = 0.45 + (hero ? 3.1 : 2.6) / 2 + 0.2;
      const spots: [number, number, number, number][] = [
        [bx - 3.4, 0.45 + 1.5, z + 1.83, 0], [bx + 1.2, 0.45 + 1.5, z + 1.83, 0],
        [bx - 4.85, top, z, Math.PI / 2], [bx + 2.45, top, z, -Math.PI / 2],
      ];
      for (const [x, y, zz, yaw] of spots) {
        this.euler.set(0, yaw, 0); this.quat.setFromEuler(this.euler);
        this.pos.set(x, y, zz); this.scl.setScalar(1);
        this.mat.compose(this.pos, this.quat, this.scl); this.windows.setMatrixAt(idx++, this.mat);
      }
    });
    this.windows.instanceMatrix.needsUpdate = true;
    this.setWindowGlow(false);
    this.game.gfx.scene.add(this.windows);
    void rng;
  }
  private setWindowGlow(night: boolean) {
    this.winNight = night;
    this.tmp.setHex(night ? 0xffc76e : 0x5a7288);
    for (let i = 0; i < 40; i++) this.windows.setColorAt(i, this.tmp);
    if (this.windows.instanceColor) this.windows.instanceColor.needsUpdate = true;
  }

  private buildPeople(rng: () => number) {
    this.residents = new THREE.InstancedMesh(personGeometry(), mats.std({ vertexColors: true, roughness: 0.8, flatShading: true }), 12);
    this.residents.name = 'houseboat-residents'; this.residents.frustumCulled = false;
    this.residents.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 12; i++) {
      this.resBoat[i] = i % BOATS_X.length;
      const bx = BOATS_X[this.resBoat[i]], z = Z_HULL - (this.resBoat[i] % 2) * 0.6 + 1.2;
      this.resX[i] = bx - 2 + rng() * 6; this.resZ[i] = z; this.resTX[i] = this.resX[i]; this.resTZ[i] = z;
      this.resYaw[i] = rng() * Math.PI * 2; this.resWait[i] = rng() * 5; this.resPhase[i] = rng() * Math.PI * 2;
      this.tmp.setHSL(rng(), 0.45, 0.45); this.residents.setColorAt(i, this.tmp);
    }
    if (this.residents.instanceColor) this.residents.instanceColor.needsUpdate = true;
    this.pets = new THREE.InstancedMesh(petGeometry(), mats.std({ vertexColors: true, roughness: 0.8, flatShading: true }), 8);
    this.pets.name = 'houseboat-pets'; this.pets.frustumCulled = false;
    this.pets.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 8; i++) {
      this.petBoat[i] = (i * 3 + 1) % BOATS_X.length;
      this.petX[i] = BOATS_X[this.petBoat[i]] - 3 + rng() * 8;
      this.petZ[i] = Z_HULL - (this.petBoat[i] % 2) * 0.6 + 1.2;
      this.petYaw[i] = rng() * Math.PI * 2; this.petWait[i] = rng() * 4;
      this.tmp.setHSL(0.07 + rng() * 0.1, 0.5, 0.5); this.pets.setColorAt(i, this.tmp);
    }
    if (this.pets.instanceColor) this.pets.instanceColor.needsUpdate = true;
    this.game.gfx.scene.add(this.residents, this.pets);
    this.folk = dressPeople(this.residents, 'casual', { owner: this.residents });
  }

  private placePerson(mesh: THREE.InstancedMesh, i: number, x: number, y: number, z: number, yaw: number, bob: number, scale = 1) {
    this.euler.set(bob, yaw, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(x, y, z); this.scl.setScalar(scale);
    this.mat.compose(this.pos, this.quat, this.scl); mesh.setMatrixAt(i, this.mat);
  }
  private pickResidentTarget(i: number, tod: number) {
    const bx = BOATS_X[this.resBoat[i]], z = Z_HULL - (this.resBoat[i] % 2) * 0.6;
    const r = Math.random();
    if (tod >= 5.5 && tod < 8.5 && r < 0.45) { this.resTX[i] = bx + (Math.random() - 0.5) * 6; this.resTZ[i] = Z_BANK + 1; } // dawn / school run
    else if (tod >= 16.5 && tod < 18.5 && r < 0.5) { this.resTX[i] = bx - 3.6; this.resTZ[i] = z + 1.2; } // galley duty
    else { this.resTX[i] = bx - 5 + Math.random() * 10; this.resTZ[i] = z + 0.6 + Math.random() * 1.2; }
  }

  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }
  private toast(big: string, small = '') { this.game.bus.emit('toast', { big, small }); }

  private rentHero() {
    const tod = this.game.gfx.timeOfDay;
    if (this.rented) { this.toast('ALREADY YOURS', 'Your houseboat sleeps warm tonight'); return; }
    if (this.game.player.cash < RENT_COST) { this.toast('RENT COSTS 20', 'You need 20 dollars for the night'); return; }
    this.pay(-RENT_COST, 'houseboat rental'); this.rented = true;
    try { localStorage.setItem(KEY, 'rented'); } catch { /* private mode */ }
    const night = tod >= 19 || tod < 6;
    this.game.player.teleport(new THREE.Vector3(0, 0.5, Z_HULL + 0.5));
    if (night) {
      this.game.player.health = Math.min(100, this.game.player.health + 40);
      this.game.gfx.timeOfDay = (tod + 8) % 24;
      this.toast('SLEPT ON THE WATER', '8 hours pass - the canal looks good at dawn');
    } else {
      this.toast('RENTED FOR TONIGHT', 'Come back after dark to sleep aboard');
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, tod = g.gfx.timeOfDay;
    const near = Math.hypot(p.x, p.z - Z_HULL) <= MAX_DIST;
    this.visible = near;
    this.kit.visible = near; this.windows.visible = near; this.residents.visible = near; this.pets.visible = near;
    if (!near) { this.hint.style.opacity = '0'; return; }
    const night = tod >= 19.5 || tod < 6.5;
    if (night !== this.winNight) this.setWindowGlow(night);
    this.kit.position.y = Math.sin(g.time * 0.5) * 0.03;

    // residents + pets walk their decks and the bank
    for (let i = 0; i < 12; i++) {
      const dx = this.resTX[i] - this.resX[i], dz = this.resTZ[i] - this.resZ[i], d = Math.hypot(dx, dz);
      if (d < 0.4) {
        this.resWait[i] -= dt;
        if (this.resWait[i] <= 0) { this.pickResidentTarget(i, tod); this.resWait[i] = 3 + Math.random() * 6; }
        this.placePerson(this.residents, i, this.resX[i], 0.5, this.resZ[i], this.resYaw[i], Math.sin(g.time * 2 + this.resPhase[i]) * 0.04);
      } else {
        const step = Math.min(d, 1.25 * dt);
        this.resX[i] += (dx / d) * step; this.resZ[i] += (dz / d) * step;
        this.resYaw[i] = Math.atan2(dx, dz);
        this.placePerson(this.residents, i, this.resX[i], 0.5, this.resZ[i], this.resYaw[i], Math.abs(Math.sin(g.time * 8 + this.resPhase[i])) * 0.08);
      }
    }
    this.residents.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < 8; i++) {
      const bx = BOATS_X[this.petBoat[i]], z = Z_HULL - (this.petBoat[i] % 2) * 0.6;
      const dx = this.petX[i] - (bx - 4 + Math.sin(g.time * 0.1 + i) * 4), dz = this.petZ[i] - (z + 1.2);
      if (Math.hypot(dx, dz) > 0.6) {
        const step = Math.min(0.6, 1.6 * dt);
        this.petX[i] -= (dx / Math.hypot(dx, dz)) * step; this.petZ[i] -= (dz / Math.hypot(dx, dz)) * step;
        this.petYaw[i] = Math.atan2(-dx, -dz);
      }
      this.placePerson(this.pets, i, this.petX[i], 0.55, this.petZ[i], this.petYaw[i], Math.abs(Math.sin(g.time * 9 + i)) * 0.1, 1);
    }
    this.pets.instanceMatrix.needsUpdate = true;

    // job-site hint blip lives for 10 real minutes
    if (this.hintSite && g.time < this.hintUntil) g.frameBlips.push({ x: this.hintSite[0], z: this.hintSite[1], color: '#ffd45a', size: 1.5 });
    else this.hintSite = null;

    // fishing minigame: marker sweeps 0..1, E in the green (0.35..0.55) lands a fish
    if (this.fishing) {
      this.marker += this.markerDir * dt * 1.15;
      if (this.marker > 1) { this.marker = 1; this.markerDir = -1; }
      if (this.marker < 0) { this.marker = 0; this.markerDir = 1; }
    }
    const railD = Math.hypot(p.x - 5.2, p.z - (Z_HULL + 0.6));
    const gangD = Math.hypot(p.x, p.z - (Z_BANK + 2));
    let action = '';
    if (this.fishing) action = `FISHING ${this.fish}/${FISH_NEED} - E in the green (${this.marker.toFixed(2)})`;
    else if (!g.player.vehicle && railD < 3.2) action = `E - Cast a line - ${LINE_COST} dollars`;
    else if (!g.player.vehicle && gangD < 3.2) action = this.rented ? 'E - Your houseboat' : `E - Rent the hero houseboat - ${RENT_COST} dollars`;
    else if (!g.player.vehicle) {
      for (const bx of BOATS_X) {
        if (bx === 0) continue;
        if (Math.hypot(p.x - bx, p.z - (Z_BANK + 2)) < 3.2) { action = `E - Visit the boat at x ${bx}`; break; }
      }
    }
    this.hint.textContent = action; this.hint.style.opacity = action ? '1' : '0';
    if (g.player.vehicle || !g.input.pressed('KeyE')) return;

    if (this.fishing) {
      if (this.marker >= 0.35 && this.marker <= 0.55) {
        this.fish++; this.catches++;
        this.toast(this.fish >= FISH_NEED ? 'LIMIT LANDED!' : `FISH ON - ${this.fish}/${FISH_NEED}`, 'Canal Row pays for its own supper');
        if (this.fish >= FISH_NEED) { this.fishing = false; this.fish = 0; this.pay(FISH_PAY, 'canal fishing'); }
      } else this.toast('IT GOT AWAY', 'Wait for the green, then press E');
      return;
    }
    if (railD < 3.2) {
      if (g.player.cash < LINE_COST) { this.toast('LINE COSTS 3', 'You need 3 dollars of tackle'); return; }
      this.pay(-LINE_COST, 'fishing line'); this.fishing = true; this.fish = 0; this.marker = 0; this.markerDir = 1;
      this.toast('LINE IN THE WATER', 'Press E when the marker is in the green - 3 fish pays 60 dollars');
      return;
    }
    if (gangD < 3.2) { this.rentHero(); return; }
    for (const bx of BOATS_X) {
      if (bx !== 0 && Math.hypot(p.x - bx, p.z - (Z_BANK + 2)) < 3.2) {
        this.visits++;
        this.hintSite = JOB_SITES[this.visits % JOB_SITES.length]; this.hintUntil = g.time + 600;
        this.toast(`VISITING ${bx > 0 ? 'EAST' : 'WEST'} CANAL ROW`, `${this.hintSite[2]} is hiring - gold blip for 10 minutes`);
        return;
      }
    }
  }
}
