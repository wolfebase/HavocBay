/**
 * S121 — The Galleon Deck. A 40 m replica galleon moored at (590, 655) off
 * the east beach, sampled from city.waterLevel, with a gangway, raised
 * quarterdeck, 6 cannons, a rigging mast with crow's nest and a waving flag.
 * 1 captain, 2 crew and 6 visitors in one InstancedMesh. DO: use the prompt at the
 * gangway for a 15 dollar deck tour (4 story-coin stops, 100-250 dollars),
 * use the prompt at the quarterdeck for a 30 s plank-walk timing run (50 dollars),
 * use the prompt at the captain's desk for a 5-minute guide shift (150-300 dollars).
 * Open 10:00-21:00, lanterns glow at dusk. Hull/deck one merged mesh, people
 * one InstancedMesh, flag one mesh — 3 draw calls, skipped beyond 600 m.
 */
import * as THREE from 'three';
import { keyHint, keyHintCap } from '../ui/KeyHint';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const CX = 590, CZ = 655, MAX_DIST = 600, OPEN = 10, CLOSE = 21;
const DECK = 1.0, QD = 2.35;
const TOUR_COST = 15, TOUR_SECS = 180, PLANK_SECS = 30, SHIFT_SECS = 300;
const PEOPLE = 9;
const COATS = [0x2b3a67, 0x6b4a2b, 0x4a5d23, 0x8a2f2f, 0x225588, 0xd8c9a0, 0x3f6b6b, 0x774477, 0xc88a3a];
/** tour stops (world x,z): gangway, cannons, mast, quarterdeck */
const STOPS: [number, number][] = [[590, 645], [586, 652], [590, 660], [590, 672]];
const GANGWAY: [number, number] = [590, 645];
const QUARTER: [number, number] = [590, 672];
const DESK: [number, number] = [596, 666];
const GREEN_LO = 0.36, GREEN_HI = 0.62;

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
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d); if (ry) g.rotateY(ry); g.translate(x, y, z); parts.push(tint(flat(g), hex));
}
function cyl(parts: THREE.BufferGeometry[], rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10) {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg); g.translate(x, y, z); parts.push(tint(flat(g), hex));
}

/** Low-poly crewman, +Z forward: coat, belt, head, tricorn. Instance colour tints the coat only via setColorAt. */
function personGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.CylinderGeometry(0.24, 0.32, 1.05, 9); body.translate(0, 0.55, 0); parts.push(tint(flat(body), 0xffffff));
  const belt = new THREE.CylinderGeometry(0.30, 0.32, 0.12, 9); belt.translate(0, 0.55, 0); parts.push(tint(flat(belt), 0x3a2a18));
  const head = new THREE.SphereGeometry(0.19, 10, 8); head.translate(0, 1.28, 0); parts.push(tint(flat(head), 0xe8c39a));
  const hat = new THREE.CylinderGeometry(0.30, 0.32, 0.06, 10); hat.translate(0, 1.44, 0); parts.push(tint(flat(hat), 0x1c1c22));
  for (const s of [-1, 1]) { const arm = new THREE.BoxGeometry(0.11, 0.75, 0.11); arm.rotateZ(s * 0.12); arm.translate(s * 0.36, 0.75, 0); parts.push(tint(flat(arm), 0xffffff)); }
  return mergeGeometries(parts, false)!;
}

export class GalleonDeck implements System {
  private group = new THREE.Group();
  private kit!: THREE.Mesh;
  private people!: THREE.InstancedMesh;
  private flag!: THREE.Mesh;
  private hint: HTMLDivElement;
  private waterY = -0.6;
  private home: [number, number][] = [];
  private homeYaw = new Float32Array(PEOPLE);
  private phase = new Float32Array(PEOPLE);
  private px = new Float32Array(PEOPLE); private pz = new Float32Array(PEOPLE); private pyaw = new Float32Array(PEOPLE);
  private mode: 'none' | 'tour' | 'plank' | 'shift' = 'none';
  private stopIdx = 0; private coins = 0; private deadline = 0;
  private marker = 0; private markerDir = 1; private charge = 0; private hits = 0;
  private holdT = 0; private shiftDone = 0;
  private tours = 0; private planks = 0; private shifts = 0;
  private wasActive = false; private announced = false;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion(); private euler = new THREE.Euler();
  private pos = new THREE.Vector3(); private scl = new THREE.Vector3(1, 1, 1); private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).galleon = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    try { const y = game.city.waterLevel(CX, CZ); if (y !== null && Number.isFinite(y)) this.waterY = y; } catch { /* sea fallback */ }
    const rng = mulberry32(121121);
    // homes (world): 0 captain at desk, 1-2 crew, 3-8 visitors (queue / rail / deck)
    const homes: [number, number, number][] = [
      [DESK[0], DESK[1], Math.PI], [585, 651, Math.PI / 2], [595, 659, -Math.PI / 2],
      [588, 646, 0], [592, 647, 0], [586, 649, 0.6], [594, 653, -0.6], [585, 663, 1.2], [596, 670, -1.0],
    ];
    for (let i = 0; i < PEOPLE; i++) {
      this.home.push([homes[i][0], homes[i][1]]); this.homeYaw[i] = homes[i][2];
      this.px[i] = homes[i][0]; this.pz[i] = homes[i][1]; this.pyaw[i] = homes[i][2];
      this.phase[i] = rng() * Math.PI * 2;
    }
    this.group.name = 'galleon-deck';
    this.group.position.set(CX, 0, CZ);
    this.game.gfx.scene.add(this.group);
    this.buildKit();
    this.people = new THREE.InstancedMesh(personGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), PEOPLE);
    this.people.name = 'galleon-people'; this.people.frustumCulled = false; this.people.visible = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < PEOPLE; i++) { this.col.setHex(COATS[i % COATS.length]); this.people.setColorAt(i, this.col); }
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.group.add(this.people);
    this.flag = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 1.3, 6, 2), mats.std({ color: 0xd84a3a, side: THREE.DoubleSide, roughness: 0.9 }));
    this.flag.name = 'galleon-flag'; this.flag.position.set(1.4, 15.2, 0); this.flag.visible = false;
    this.group.add(this.flag);
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }
  private near(x: number, z: number, r: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z) <= r; }
  private pay(n: number, reason: string) { this.game.bus.emit('cash', { amount: n, reason }); }
  private toast(big: string, small: string) { this.game.bus.emit('toast', { big, small }); }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const wood = 0x7a5636, dark = 0x4f3822, hull = 0x8a5a33, cream = 0xf2e6c8, gold = 0xd8a83a, iron = 0x2e3238, sail = 0xe8dcc0;
    // hull: raked stem/stern via stepped boxes, plus a curved-ish keel slab
    box(parts, 12.5, 2.2, 38, 0, 0.1, 0, hull);
    box(parts, 10.5, 2.4, 5, 0, 0.3, -19.5, hull, 0.18); box(parts, 10.5, 2.4, 5, 0, 0.3, 19.5, hull, -0.18);
    box(parts, 11.5, 1.0, 38.5, 0, 1.35, 0, dark); // deck edge
    box(parts, 10.6, 0.35, 36.5, 0, DECK, 0, wood); // main deck
    for (let i = 0; i < 8; i++) box(parts, 10.6, 0.06, 0.5, 0, DECK + 0.19, -16 + i * 4.6, 0x9a7346); // plank seams
    // rail bulwarks + stanchions
    for (const s of [-1, 1]) { box(parts, 0.35, 0.9, 36, s * 5.9, DECK + 0.5, 0, wood); for (let i = 0; i < 8; i++) cyl(parts, 0.07, 0.07, 0.9, s * 5.9, DECK + 0.5, -16 + i * 4.6, dark, 6); }
    // quarterdeck (raised, stern +z) with cabin, desk and plank
    box(parts, 11.5, 1.2, 8.5, 0, DECK + 0.6, 17.5, dark);
    box(parts, 11.2, 0.3, 8.2, 0, QD, 17.5, wood);
    box(parts, 5.5, 2.4, 0.4, 0, QD + 1.2, 20.6, hull); box(parts, 5.5, 2.4, 0.4, -2.9, QD + 1.2, 17.5, hull); box(parts, 5.5, 2.4, 0.4, 2.9, QD + 1.2, 17.5, hull);
    box(parts, 5.8, 0.5, 5.8, 0, QD + 0.3, 19.5, dark); // cabin roof slab
    box(parts, 2.4, 0.9, 1.2, 6, QD + 0.45, 11, wood); // captain's desk
    const plank = new THREE.BoxGeometry(1.1, 0.12, 5.5); plank.rotateX(0.42); plank.translate(0, QD + 0.6, 23.6); parts.push(tint(flat(plank), 0xb08a54));
    // forecastle (bow, -z) with bowsprit
    box(parts, 11.2, 1.0, 6, 0, DECK + 0.5, -18.5, dark);
    const sprit = new THREE.CylinderGeometry(0.12, 0.16, 8, 8); sprit.rotateX(Math.PI / 2 - 0.35); sprit.translate(0, DECK + 1.6, -23.5); parts.push(tint(flat(sprit), wood));
    // mast + yards + sails + crow's nest
    cyl(parts, 0.28, 0.38, 15.5, 0, DECK + 7.7, 0, wood, 10);
    cyl(parts, 0.34, 0.42, 5.2, 0, DECK + 1.8, 0, wood, 10); // foremast short
    for (const [y, len] of [[11.5, 9.5], [9.0, 10.5], [6.2, 11.5]] as [number, number][]) {
      const yard = new THREE.CylinderGeometry(0.09, 0.09, len, 6); yard.rotateZ(Math.PI / 2); yard.translate(0, DECK + y, 0); parts.push(tint(flat(yard), dark));
      const cl = new THREE.PlaneGeometry(len - 0.6, y - (y > 10 ? 3.4 : 2.6)); cl.translate(0, DECK + y - (y > 10 ? 1.9 : 1.5), 0.04); parts.push(tint(flat(cl), sail));
    }
    cyl(parts, 0.9, 0.7, 0.5, 0, DECK + 12.6, 0, dark, 10); // crow's nest floor
    cyl(parts, 0.9, 0.9, 0.9, 0, DECK + 13.0, 0, wood, 10);
    cyl(parts, 0.04, 0.04, 3.2, 0, DECK + 15.6, 0, iron, 6); // flag pole
    // 6 cannons (3 per side)
    for (const s of [-1, 1]) for (let i = 0; i < 3; i++) {
      const z = -10 + i * 9;
      const barrel = new THREE.CylinderGeometry(0.16, 0.22, 1.9, 9); barrel.rotateZ(Math.PI / 2); barrel.translate(s * 5.3, DECK + 0.5, z); parts.push(tint(flat(barrel), iron));
      box(parts, 0.7, 0.35, 1.1, s * 4.6, DECK + 0.25, z, wood); cyl(parts, 0.14, 0.14, 0.5, s * 4.6, DECK + 0.1, z - 0.4, dark, 6);
    }
    // barrels, crates, lantern posts, gangway, mooring
    for (let i = 0; i < 4; i++) cyl(parts, 0.42, 0.42, 0.95, -3.6 + (i % 2) * 0.95, DECK + 0.48, -4 + Math.floor(i / 2) * 2.2, 0x9a6a3a, 10);
    box(parts, 1.2, 1.2, 1.2, 3.8, DECK + 0.6, -6, 0x8a6a42); box(parts, 1.0, 1.0, 1.0, 3.8, DECK + 1.7, -6, 0x9a7a4a);
    for (const [lx, lz] of [[-5.9, -12], [5.9, -12], [-5.9, 8], [5.9, 8], [0, 21.8]] as [number, number][]) {
      cyl(parts, 0.06, 0.06, 2.2, lx, DECK + 1.1, lz, iron, 6);
      const lamp = new THREE.SphereGeometry(0.18, 8, 6); lamp.translate(lx, DECK + 2.25, lz); parts.push(tint(flat(lamp), 0xffd76a));
    }
    const gang = new THREE.BoxGeometry(1.4, 0.12, 11); gang.rotateX(0.32); gang.translate(0, DECK - 0.9, -14.5); parts.push(tint(flat(gang), 0xb08a54));
    for (const s of [-1, 1]) cyl(parts, 0.06, 0.06, 3.4, s * 0.7, DECK - 0.9, -14.5, iron, 6);
    // gold trim + stern lanterns
    box(parts, 11.6, 0.22, 38.2, 0, 1.75, 0, gold);
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.85 }));
    this.kit.name = 'galleon-kit'; this.kit.frustumCulled = false; this.kit.visible = false;
    this.group.add(this.kit);
  }

  debug() {
    return {
      active: this.wasActive, visible: this.kit.visible, visitors: PEOPLE, crew: 3,
      tour: this.mode === 'tour', mode: this.mode, stop: this.stopIdx, coins: this.coins,
      hits: this.hits, tours: this.tours, planks: this.planks, shifts: this.shifts,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private endMode(msg: string) { this.mode = 'none'; this.holdT = 0; this.charge = 0; if (msg) this.toast(msg.split('|')[0], msg.split('|')[1] ?? ''); }

  private startTour() {
    if (this.game.player.cash < TOUR_COST) { this.toast('TOUR COSTS 15', 'The captain shakes his head - a deck tour is 15 dollars'); return; }
    this.pay(-TOUR_COST, 'galleon deck tour'); this.mode = 'tour'; this.stopIdx = 0; this.coins = 0; this.deadline = this.game.time + TOUR_SECS;
    this.toast('DECK TOUR', 'Follow the captain: 4 stops, collect a story coin at each');
  }
  private startPlank() { this.mode = 'plank'; this.hits = 0; this.charge = 0; this.marker = 0; this.markerDir = 1; this.deadline = this.game.time + PLANK_SECS; this.toast('WALK THE PLANK', `${keyHintCap('E', true)} while the marker is in the green - 3 times`); }
  private startShift() {
    this.mode = 'shift'; this.shiftDone = 0; this.holdT = 0; this.deadline = this.game.time + SHIFT_SECS;
    this.toast('GUIDE SHIFT', `Walk each visitor to a marked spot, then ${keyHint('E', true)} for 2 seconds`);
  }
  private barText(): string {
    const cells = 16; let s = '';
    for (let i = 0; i < cells; i++) { const v = (i + 0.5) / cells; s += v >= GREEN_LO && v <= GREEN_HI ? '=' : (v < this.marker ? '#' : '.'); }
    return s;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const dist = Math.hypot(p.x - CX, p.z - CZ);
    const visible = dist <= MAX_DIST;
    this.kit.visible = this.people.visible = this.flag.visible = visible;
    if (!visible) { this.wasActive = false; this.hint.style.opacity = '0'; return; }
    this.wasActive = true;
    const tod = g.gfx.timeOfDay, isOpen = this.open();
    const bob = Math.sin(g.time * 0.7) * 0.07;
    this.group.position.y = bob; this.group.rotation.z = Math.sin(g.time * 0.5) * 0.012; this.group.rotation.x = Math.cos(g.time * 0.6) * 0.01;
    this.flag.rotation.y = Math.sin(g.time * 2.1) * 0.35; this.flag.rotation.z = Math.sin(g.time * 3.1) * 0.12;
    if (!this.announced) { this.announced = true; this.toast('THE GALLEON DECK', `A replica pirate ship - ${keyHint()} at the gangway for a tour`); }

    let action = '';
    const onFoot = !g.player.vehicle;
    // ---- active modes ----
    if (this.mode === 'tour') {
      if (g.time >= this.deadline) this.endMode('TOUR OVER|The captain waves you off - try again');
      else {
        const [sx, sz] = STOPS[this.stopIdx];
        this.game.frameBlips.push({ x: sx, z: sz, color: '#ffd23e', size: 2 });
        if (this.near(sx, sz, 3.5)) action = `${keyHint()} — Story coin ${this.coins + 1} of 4 · ${Math.ceil(this.deadline - g.time)}s left`;
        if (onFoot && g.input.pressed('KeyE') && this.near(sx, sz, 3.5)) {
          this.coins++; this.stopIdx++;
          if (this.stopIdx >= STOPS.length) {
            const payAmt = 100 + Math.floor(Math.random() * 151); this.tours++; this.mode = 'none';
            this.pay(payAmt, 'galleon deck tour'); this.toast('TOUR COMPLETE', `All 4 story coins - +${payAmt} dollars`);
          } else this.toast('STORY COIN', `Coin ${this.coins} of 4 - on to the next stop`);
        }
      }
    } else if (this.mode === 'plank') {
      if (g.time >= this.deadline) this.endMode('PLANK FAILED|The captain winches you back aboard - no doubloon');
      else {
        this.marker += this.markerDir * dt * 1.35;
        if (this.marker > 1) { this.marker = 1; this.markerDir = -1; } if (this.marker < 0) { this.marker = 0; this.markerDir = 1; }
        const inGreen = this.marker >= GREEN_LO && this.marker <= GREEN_HI;
        if (onFoot && g.input.down('KeyE') && inGreen) this.charge += dt; else this.charge = Math.max(0, this.charge - dt * 2);
        if (this.charge >= 0.35 && inGreen) {
          this.hits++; this.charge = 0; this.marker = this.markerDir > 0 ? GREEN_LO : GREEN_HI;
          if (this.hits >= 3) { this.planks++; this.mode = 'none'; this.pay(50, 'plank walk doubloon'); this.toast('DOUBLOON!', '+50 dollars - you walked the plank like a legend'); }
        }
        action = `PLANK ${this.hits}/3 · ${this.barText()} · ${keyHint('E', true)} in =`;
      }
    } else if (this.mode === 'shift') {
      if (g.time >= this.deadline) this.endMode('SHIFT OVER|Not every visitor was guided - no pay');
      else {
        const vi = 3 + this.shiftDone; // visitors 3..8, in order
        const vx = this.home[vi][0], vz = this.home[vi][1];
        this.game.frameBlips.push({ x: vx, z: vz, color: '#7ee0ff', size: 2 });
        if (this.near(vx, vz, 3)) {
          if (onFoot && g.input.down('KeyE')) { this.holdT += dt; action = `${keyHintCap('E', true)} — Guide visitor ${this.shiftDone + 1} of 6 · ${this.holdT.toFixed(1)}/2.0s`; }
          else { this.holdT = Math.max(0, this.holdT - dt * 2); action = `${keyHint()} — Guide visitor ${this.shiftDone + 1} of 6`; }
          if (this.holdT >= 2) {
            this.shiftDone++; this.holdT = 0;
            if (this.shiftDone >= 6) {
              const payAmt = 150 + Math.floor(Math.random() * 151); this.shifts++; this.mode = 'none';
              this.pay(payAmt, 'galleon guide shift'); this.toast('SHIFT DONE', `6 visitors guided - +${payAmt} dollars`);
            }
          }
        } else action = `Guide visitor ${this.shiftDone + 1} of 6 · ${Math.ceil(this.deadline - g.time)}s left`;
      }
    }
    // ---- idle interactions ----
    if (this.mode === 'none' && isOpen && onFoot) {
      if (this.near(GANGWAY[0], GANGWAY[1], 4)) action = `${keyHint()} — Deck tour · 15 dollars`;
      else if (this.near(QUARTER[0], QUARTER[1], 3.5)) action = `${keyHint()} — Walk the plank · 30 seconds`;
      else if (this.near(DESK[0], DESK[1], 3.5)) action = `${keyHint()} — Guide shift · 5 minutes`;
      else if (dist < 26 && tod >= 17) action = 'Lanterns glow at dusk on the galleon';
    } else if (this.mode === 'none' && !isOpen && dist < 26) action = 'The galleon opens at 10:00';
    this.hint.textContent = action; this.hint.style.opacity = action ? '1' : '0';
    if (this.mode === 'none' && isOpen && onFoot && g.input.pressed('KeyE')) {
      if (this.near(GANGWAY[0], GANGWAY[1], 4)) this.startTour();
      else if (this.near(QUARTER[0], QUARTER[1], 3.5)) this.startPlank();
      else if (this.near(DESK[0], DESK[1], 3.5)) this.startShift();
    }
    // ---- people: captain walks tour stops, others idle / pace ----
    for (let i = 0; i < PEOPLE; i++) {
      let tx = this.home[i][0], tz = this.home[i][1], yaw = this.homeYaw[i], y = DECK + 0.12;
      if (i === 0 && this.mode === 'tour') { tx = STOPS[Math.min(this.stopIdx, STOPS.length - 1)][0]; tz = STOPS[Math.min(this.stopIdx, STOPS.length - 1)][1]; yaw = Math.PI; }
      if (i === 0 && this.mode === 'shift' && this.shiftDone < 6) { tx = this.home[3 + this.shiftDone][0]; tz = this.home[3 + this.shiftDone][1]; yaw = 0; }
      const dx = tx - this.px[i], dz = tz - this.pz[i], d = Math.hypot(dx, dz);
      if (d > 0.25) { const sp = Math.min(d, (i === 0 ? 2.2 : 0.7) * dt); this.px[i] += (dx / d) * sp; this.pz[i] += (dz / d) * sp; this.pyaw[i] = Math.atan2(dx, dz); }
      else { this.pyaw[i] += (yaw - this.pyaw[i]) * Math.min(1, 3 * dt); if (i >= 3) this.pyaw[i] += Math.sin(g.time * 0.4 + this.phase[i]) * 0.002; }
      y = (this.pz[i] - CZ >= 13.25 ? QD : DECK) + 0.12 + (i >= 3 && this.mode === 'none' ? Math.abs(Math.sin(g.time * 1.4 + this.phase[i])) * 0.03 : 0);
      this.euler.set(Math.sin(g.time * 2 + this.phase[i]) * 0.03, this.pyaw[i], 0, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.pos.set(this.px[i] - CX, y, this.pz[i] - CZ);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.people.setMatrixAt(i, this.mat);
    }
    this.people.instanceMatrix.needsUpdate = true;
  }
}
