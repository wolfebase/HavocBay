/**
 * S200 - The Docks Flea Market. Outdoor weekend market on block centre
 * (558, 153): 16 stalls in 4 kinds under striped canopies, a central
 * haggling ring, a treasure table and string lights. 32 instanced browsers
 * haggle / browse / queue, 4 instanced vendors work the counters.
 * DO: press E at a stall for a 3-round haggle, E at the treasure table for
 * a 10 dollar crate hunt (1 of 8 hides a prize), E at the ring for a
 * 3-hit timing-bar showdown. 09:00-17:00. One merged kit + 2 instanced
 * draws, no per-frame allocations, skipped beyond 600 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { BeltGround } from './BeltGround';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';

const CX = 558, CZ = 153, MAX_DIST = 600;
const OPEN_H = 9, CLOSE_H = 17;
const BROWSERS = 32, VENDORS = 4;
const KINDS = ['records', 'clothes', 'tools', 'bric-a-brac'] as const;
const KIND_LABEL = ['RECORDS', 'CLOTHES', 'TOOLS', 'BRIC-A-BRAC'];
const KIND_ITEM = ['vinyl 45', 'vintage shirt', 'second-hand wrench', 'silver spoon'];
const PALETTES = [0xd81f2b, 0x2ec4ff, 0xff8c1a, 0x35e08a, 0xb45cff, 0xff4d8a, 0xffd23e, 0xffe9c8];
const TREASURE_X = 566, TREASURE_Z = 153;
const RING_X = 550, RING_Z = 153;
const CRATE_SPOTS: [number, number][] = [
  [562.6, 150.6], [565, 149.6], [567.4, 149.8], [569.4, 151.6],
  [569.2, 154.6], [567.2, 156.2], [564.8, 156.4], [562.8, 154.4],
];

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number,
  x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  if (sx !== 1 || sy !== 1 || sz !== 1) g.scale(sx, sy, sz);
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}
/** Low-poly person, +Z forward: body, head, arms. Shirt colour from instanceColor. */
function personGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.CylinderGeometry(0.22, 0.30, 1.05, 8); body.translate(0, 0.85, 0);
  parts.push(tint(flat(body), 0xffffff));
  const head = new THREE.SphereGeometry(0.19, 10, 8); head.translate(0, 1.55, 0);
  parts.push(tint(flat(head), 0xf2c9a0));
  const legs = new THREE.BoxGeometry(0.44, 0.42, 0.24); legs.translate(0, 0.21, 0);
  parts.push(tint(flat(legs), 0x2b2f3a));
  for (const s of [-1, 1]) {
    const arm = new THREE.BoxGeometry(0.11, 0.62, 0.11); arm.translate(s * 0.34, 0.9, 0);
    parts.push(tint(flat(arm), 0xffffff));
  }
  return mergeGeometries(parts, false)!;
}

export class FleaMarket implements System {
  static anchor = { x: 558, z: 151.5, r: 75 };
  static spot = [515, 2, 155, 558, 2, 152];
  private belt: BeltGround | null = null;
  private idea: THREE.Mesh | null = null;
  private restGroup = new THREE.Group();
  private restRing: InstHandle | null = null;
  readonly position = new THREE.Vector3(CX, 2, CZ);
  private kit!: THREE.Mesh;
  private browsers!: THREE.InstancedMesh;
  private folk: Crowd | null = null; // real people (PeopleKit) in place of the boxes
  private vendors!: THREE.InstancedMesh;
  private vendorModels: CharacterModel[] = [];
  private hint: HTMLDivElement;
  private visible = false;
  private groundY = 0.18;
  private stalls: { x: number; z: number; kind: number; asking: number }[] = [];
  private bx = new Float32Array(BROWSERS); private bz = new Float32Array(BROWSERS);
  private byaw = new Float32Array(BROWSERS); private btx = new Float32Array(BROWSERS);
  private btz = new Float32Array(BROWSERS); private bphase = new Float32Array(BROWSERS);
  private bpause = new Float32Array(BROWSERS); private bwalk = new Uint8Array(BROWSERS);
  private vx = new Float32Array(VENDORS); private vz = new Float32Array(VENDORS);
  private vyaw = new Float32Array(VENDORS);
  private mode: 'none' | 'haggle' | 'hunt' | 'showdown' = 'none';
  private hStall = -1; private hRound = 0; private hPrice = 0; private hFloor = 0;
  private huntPrize = -1; private huntHold = 0; private huntCd = 0; private hunting = false;
  private sdHits = 0; private sdPhase = 0; private sdTime = 0;
  private bought = 0; private prizes = 0; private ringWins = 0;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3();
  private scl = new THREE.Vector3(1, 1, 1); private tmpCol = new THREE.Color();

  constructor(private game: Game) {
    (game as any).fleaMarket = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.groundY = y; } catch { /* flat fallback */ }
    const rng = mulberry32(200200);
    for (let i = 0; i < 16; i++) {
      const col = i % 8, row = i < 8 ? 0 : 1;
      this.stalls.push({
        x: 538 + col * 5.71, z: row === 0 ? 145 : 161, kind: i % 4,
        asking: 15 + Math.floor(rng() * 46),
      });
    }
    this.buildRest();
    this.buildKit();
    const pGeo = personGeometry();
    const personMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 });
    this.browsers = new THREE.InstancedMesh(pGeo, personMat, BROWSERS);
    this.browsers.name = 'flea-browsers'; this.browsers.frustumCulled = false;
    this.browsers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < BROWSERS; i++) {
      this.bx[i] = 540 + rng() * 36; this.bz[i] = 147 + rng() * 10;
      this.byaw[i] = rng() * Math.PI * 2; this.bphase[i] = rng() * 6.28;
      this.tmpCol.setHSL((i * 0.6180339887) % 1, 0.6, 0.55);
      this.browsers.setColorAt(i, this.tmpCol);
      this.pickTarget(i);
    }
    if (this.browsers.instanceColor) this.browsers.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.browsers);
    this.folk = dressPeople(this.browsers, 'casual', { trial: true, owner: this.browsers });
    this.vendors = new THREE.InstancedMesh(pGeo, personMat, VENDORS);
    this.vendors.name = 'flea-vendors'; this.vendors.frustumCulled = false;
    this.vendors.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let v = 0; v < VENDORS; v++) {
      const st = this.stalls[v * 4];
      this.vx[v] = st.x; this.vz[v] = st.z + (st.z < CZ ? -1.1 : 1.1);
      this.vyaw[v] = st.z < CZ ? 0 : Math.PI;
      this.tmpCol.setHSL(0.55 + v * 0.12, 0.7, 0.5);
      this.vendors.setColorAt(v, this.tmpCol);
    }
    if (this.vendors.instanceColor) this.vendors.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.vendors);
    this.vendors.visible = false;
    for (let v = 0; v < VENDORS; v++) {
      let seed = (v + 1) * 15485863;
      const m = new CharacterModel(MODELS[v % 2 ? 'woman' : 'man']);
      const look = randomLook('casual', v % 2 === 1, () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; });
      look.top = PALETTES[v % PALETTES.length]; look.jacket = null;
      m.applyLook(look);
      m.object.position.set(this.vx[v], this.groundY, this.vz[v]);
      m.object.rotation.y = this.vyaw[v];
      m.object.visible = false;
      game.gfx.scene.add(m.object);
      this.vendorModels.push(m);
    }
    this.kit.visible = this.browsers.visible = false;
    this.buildGramophone();
    this.belt = new BeltGround(game.gfx.scene, { name: 'FLEA MARKET', x0: 526, x1: 590, z0: 139, z1: 164, gate: ['w', 151.5], path: [[505.6, 151.5]], floor: 'gravel', edge: 'hedge', trees: [[522, 141], [594, 141], [522, 162], [594, 162]], tree: 'wide', people: [[528, 150, 1.5], [528, 153, 3.1], [527, 144, 1.3], [527, 159, 3.1]] });
  }

  /** At rest: only the FLEA MARKET sign and a 2.5 m ring at (558, 153). */
  private buildRest() {
    this.restGroup.name = 'flea-market-rest';
    props.add(this.restGroup, 'sign', { x: CX, z: CZ + 3.5, text: 'FLEA MARKET', color: 0xffd23e });
    this.restRing = inst.add('ring', { x: CX, y: this.groundY + 0.05, z: CZ, scale: 2.5, color: 0xffd23e, owner: this.restGroup });
    this.game.gfx.scene.add(this.restGroup);
  }

  dispose() {
    this.restRing?.remove(); this.restRing = null;
    this.game.gfx.scene.remove(this.restGroup);
    this.belt?.dispose(); this.belt = null;
    this.idea?.removeFromParent(); this.idea?.geometry.dispose(); this.idea = null;
    this.kit?.removeFromParent(); this.kit?.geometry.dispose();
    this.folk?.dispose(); this.folk = null;
    this.browsers?.removeFromParent(); this.browsers?.geometry.dispose();
    this.vendors?.removeFromParent(); this.vendors?.geometry.dispose();
    for (const m of this.vendorModels) m.object.removeFromParent();
    this.vendorModels.length = 0;
    this.hint.remove();
    delete (this.game as any).fleaMarket;
  }

  /** Gramophone with a big brass horn on two suitcases at (530, 145); stays when the market is closed. */
  private buildGramophone() {
    const parts: THREE.BufferGeometry[] = [];
    let gy = this.groundY;
    try { const y = this.game.city.heightAt(530, 145); if (Number.isFinite(y)) gy = y; } catch { /* flat fallback */ }
    part(parts, new THREE.BoxGeometry(0.9, 0.22, 0.62), 0x7a3b22, 530, gy + 0.11, 145);
    part(parts, new THREE.BoxGeometry(0.84, 0.2, 0.58), 0x4a6b3a, 530, gy + 0.32, 145);
    part(parts, new THREE.BoxGeometry(0.5, 0.2, 0.46), 0x5a3520, 530.1, gy + 0.52, 145);
    part(parts, new THREE.CylinderGeometry(0.21, 0.21, 0.03, 20), 0x1a1a1a, 530.1, gy + 0.64, 145);
    part(parts, new THREE.CylinderGeometry(0.07, 0.07, 0.035, 12), 0xd8402f, 530.1, gy + 0.645, 145);
    // the horn: neck up from the back of the box, a flared brass bell that looks at the entrance (west)
    part(parts, new THREE.CylinderGeometry(0.035, 0.045, 0.75, 8), 0xb08d3a, 530.34, gy + 0.98, 145);
    part(parts, new THREE.SphereGeometry(0.06, 10, 8), 0xb08d3a, 530.34, gy + 1.36, 145);
    const bell = [[0.04, 0], [0.07, 0.2], [0.13, 0.4], [0.24, 0.58], [0.4, 0.7], [0.56, 0.76]].map(([r, y]) => new THREE.Vector2(r, y));
    part(parts, new THREE.LatheGeometry(bell, 20), 0xd8a83a, 530.34, gy + 1.36, 145, 0, 0, Math.PI / 2 - 0.3);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose()); if (!geo) return;
    this.idea = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35, side: THREE.DoubleSide }));
    this.idea.name = 'flea-gramophone'; this.idea.castShadow = false;
    this.game.gfx.scene.add(this.idea);
  }

  busy() { return this.mode !== 'none'; }
  debug() {
    return {
      active: this.isOpen(), visible: this.visible, stalls: 16, browsers: BROWSERS,
      vendors: VENDORS, hunting: this.hunting, mode: this.mode,
      bought: this.bought, prizes: this.prizes, ringWins: this.ringWins,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private pickTarget(i: number) {
    const r = Math.random();
    if (r < 0.55) {
      const st = this.stalls[Math.floor(Math.random() * 16)];
      this.btx[i] = st.x + (Math.random() - 0.5) * 2; this.btz[i] = st.z + (st.z < CZ ? 2.2 : -2.2);
    } else {
      this.btx[i] = 540 + Math.random() * 36; this.btz[i] = 148 + Math.random() * 8;
    }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const gy = this.groundY;
    for (const st of this.stalls) {
      const pal = PALETTES[st.kind], pal2 = PALETTES[(st.kind + 3) % PALETTES.length];
      part(parts, new THREE.BoxGeometry(4.4, 0.95, 1.1), 0x6a4a2a, st.x, gy + 0.48, st.z);
      part(parts, new THREE.BoxGeometry(4.6, 0.08, 1.3), 0x9a7a4a, st.x, gy + 1.0, st.z);
      for (const dx of [-2.2, 2.2]) for (const dz of [-0.55, 0.55])
        part(parts, new THREE.BoxGeometry(0.09, 2.1, 0.09), 0x7a5a34, st.x + dx, gy + 1.05, st.z + dz);
      for (let s = 0; s < 5; s++)
        part(parts, new THREE.BoxGeometry(0.94, 0.06, 1.6), s % 2 ? pal : pal2,
          st.x - 2.12 + s * 1.06, gy + 2.12, st.z);
      const goodsCol = [0xffe9c8, 0x35e08a, 0x9aa0a6, 0xd81f2b][st.kind];
      for (let g = 0; g < 4; g++)
        part(parts, new THREE.SphereGeometry(0.16, 7, 5), goodsCol,
          st.x - 1.6 + g * 1.05, gy + 1.18, st.z + (g % 2 ? 0.2 : -0.2));
    }
    // haggling ring: chalk circle + 4 posts + banner
    const ring = new THREE.TorusGeometry(2.4, 0.07, 6, 28); ring.rotateX(Math.PI / 2);
    part(parts, ring, 0xffd23e, RING_X, gy + 0.06, RING_Z);
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * Math.PI * 2;
      part(parts, new THREE.BoxGeometry(0.12, 2.2, 0.12), 0x8a6a3a,
        RING_X + Math.cos(a) * 2.4, gy + 1.1, RING_Z + Math.sin(a) * 2.4);
    }
    part(parts, new THREE.BoxGeometry(3.2, 0.5, 0.08), 0xffd23e, RING_X, gy + 2.0, RING_Z);
    // treasure table + 8 crates
    part(parts, new THREE.BoxGeometry(3.4, 1.0, 1.6), 0x6a4a2a, TREASURE_X, gy + 0.5, TREASURE_Z);
    part(parts, new THREE.BoxGeometry(3.6, 0.08, 1.8), 0x9a7a4a, TREASURE_X, gy + 1.04, TREASURE_Z);
    part(parts, new THREE.SphereGeometry(0.22, 8, 6), 0xffd23e, TREASURE_X - 1.1, gy + 1.25, TREASURE_Z);
    part(parts, new THREE.SphereGeometry(0.22, 8, 6), 0x2ec4ff, TREASURE_X + 1.1, gy + 1.25, TREASURE_Z);
    for (const [cx, cz] of CRATE_SPOTS) {
      part(parts, new THREE.BoxGeometry(0.8, 0.7, 0.8), 0x8a6a3a, cx, gy + 0.35, cz);
      part(parts, new THREE.BoxGeometry(0.84, 0.08, 0.84), 0xa8844e, cx, gy + 0.72, cz);
    }
    // string-light poles + festoon bulbs across the aisle
    for (const px of [540, 558, 576]) {
      part(parts, new THREE.CylinderGeometry(0.09, 0.11, 3.4, 6), 0x4a4a4a, px, gy + 1.7, 153);
      for (let b = 0; b < 9; b++) {
        const fx = px - 8.5 + b * 2.125, sag = Math.sin((b / 8) * Math.PI) * 0.35;
        part(parts, new THREE.SphereGeometry(0.09, 6, 5), PALETTES[b % PALETTES.length], fx, gy + 3.25 - sag, 153);
      }
    }
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!,
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }));
    this.kit.name = 'flea-market-kit'; this.kit.frustumCulled = false;
    this.game.gfx.scene.add(this.kit);
  }

  private placePerson(mesh: THREE.InstancedMesh, idx: number, x: number, z: number, yaw: number, bob: number) {
    this.euler.set(0, yaw, Math.sin(bob) * 0.04, 'YXZ');
    this.quat.setFromEuler(this.euler);
    this.pos.set(x, this.groundY + Math.abs(Math.sin(bob)) * 0.05, z);
    this.mat.compose(this.pos, this.quat, this.scl);
    mesh.setMatrixAt(idx, this.mat);
  }

  private nearestStall(p: THREE.Vector3): number {
    let best = -1, bd = 3.4;
    for (let i = 0; i < this.stalls.length; i++) {
      const d = Math.hypot(p.x - this.stalls[i].x, p.z - this.stalls[i].z);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, t = g.time;
    const dist = Math.hypot(p.x - CX, p.z - CZ);
    const open = this.isOpen();
    // Belt is ground dressing only: hide it when closed so rest is sign + ring only.
    if (this.belt && !open) this.belt.root.visible = false;
    this.restGroup.visible = dist <= MAX_DIST;
    this.visible = open && dist <= MAX_DIST;
    this.kit.visible = this.visible;
    if (this.idea) this.idea.visible = this.visible;
    if (!this.visible) {
      if (this.mode !== 'none') this.cancelMode();
      this.browsers.visible = false; this.vendors.visible = false;
      for (const m of this.vendorModels) m.object.visible = false;
      this.hint.style.opacity = '0';
      return;
    }
    this.browsers.visible = true;
    for (const m of this.vendorModels) m.object.visible = true;
    this.huntCd = Math.max(0, this.huntCd - dt);
    if (this.mode === 'hunt' && !this.hunting) this.mode = 'none';

    let action = '';
    const inRing = Math.hypot(p.x - RING_X, p.z - RING_Z) < 2.6;
    const atTable = Math.hypot(p.x - TREASURE_X, p.z - TREASURE_Z) < 3.2;
    const stallIdx = this.mode === 'haggle' ? this.hStall : this.nearestStall(p);
    if (!g.player.vehicle) {
      if (this.mode === 'haggle' && stallIdx >= 0) {
        action = `E — Offer ${this.hRound + 1}/3 · asking ${this.hPrice} dollars for a ${KIND_ITEM[this.stalls[stallIdx].kind]} (floor ${this.hFloor})`;
      } else if (this.mode === 'showdown') {
        const zone = this.sdPhase >= 0.42 && this.sdPhase <= 0.58;
        action = `SHOWDOWN ${this.sdHits}/3 · marker ${Math.round(this.sdPhase * 100)}${zone ? ' — IN THE GREEN: PRESS E!' : ''} · ${Math.max(0, this.sdTime).toFixed(0)}s`;
      } else if (this.mode === 'hunt') {
        action = `TREASURE HUNT — hold E on a crate · ${this.huntHold.toFixed(1)}/2s`;
      } else if (atTable) {
        action = this.huntCd > 0 ? 'Treasure table — prize found, come back later' : 'E — Treasure hunt · 10 dollars, 1 of 8 crates hides a prize';
      } else if (inRing) {
        action = 'E — Haggling-ring showdown · 3 timing hits pay 50 dollars';
      } else if (stallIdx >= 0) {
        action = `E — Haggle at ${KIND_LABEL[this.stalls[stallIdx].kind]} · ${KIND_ITEM[this.stalls[stallIdx].kind]} · asking ${this.stalls[stallIdx].asking} dollars`;
      }
    }
    this.hint.textContent = action;
    this.hint.style.opacity = action ? '1' : '0';

    if (!g.player.vehicle && g.input.pressed('KeyE')) {
      if (this.mode === 'haggle') this.haggleStep(stallIdx);
      else if (this.mode === 'showdown' && this.sdPhase >= 0.42 && this.sdPhase <= 0.58) {
        this.sdHits++;
        if (this.sdHits >= 3) {
          this.mode = 'none'; this.ringWins++;
          g.bus.emit('cash', { amount: 50, reason: 'haggling-ring showdown' });
          g.bus.emit('toast', { big: 'RING WINNER!', small: '+50 dollars — the crowd goes wild' });
        }
      } else if (this.mode === 'hunt') {
        // handled by hold below
      } else if (atTable && this.huntCd <= 0) this.startHunt();
      else if (inRing) { this.mode = 'showdown'; this.sdHits = 0; this.sdPhase = 0; this.sdTime = 20; }
      else if (stallIdx >= 0) {
        this.mode = 'haggle'; this.hStall = stallIdx; this.hRound = 0;
        this.hPrice = this.stalls[stallIdx].asking;
        this.hFloor = Math.max(10, Math.round(this.hPrice * 0.6));
      }
    }

    if (this.mode === 'haggle' && (stallIdx < 0 || Math.hypot(p.x - this.stalls[this.hStall].x, p.z - this.stalls[this.hStall].z) > 4.5)) {
      this.cancelMode();
      g.bus.emit('toast', { big: 'WALKED AWAY', small: 'The vendor shrugs and turns to the next browser' });
    }
    if (this.mode === 'showdown') {
      this.sdTime -= dt;
      this.sdPhase += dt * 0.9; if (this.sdPhase > 1) this.sdPhase = 0;
      if (this.sdTime <= 0) {
        this.mode = 'none';
        g.bus.emit('toast', { big: 'SHOWDOWN LOST', small: 'The ring keeps its prize' });
      }
    }
    if (this.mode === 'hunt') {
      this.hunting = true;
      let nearCrate = false;
      for (const [cx, cz] of CRATE_SPOTS)
        if (Math.hypot(p.x - cx, p.z - cz) < 1.6) { nearCrate = true; break; }
      if (nearCrate && g.input.down('KeyE') && !g.player.vehicle) {
        this.huntHold += dt;
        if (this.huntHold >= 2) {
          let opened = 0, od = 1e9;
          for (let ci = 0; ci < CRATE_SPOTS.length; ci++) {
            const d = Math.hypot(p.x - CRATE_SPOTS[ci][0], p.z - CRATE_SPOTS[ci][1]);
            if (d < od) { od = d; opened = ci; }
          }
          this.hunting = false; this.mode = 'none'; this.huntHold = 0; this.huntCd = 600;
          if (opened === this.huntPrize) {
            const pay = 100 + Math.floor(Math.random() * 201);
            this.prizes++;
            g.bus.emit('cash', { amount: pay, reason: 'flea-market treasure' });
            g.bus.emit('toast', { big: 'TREASURE!', small: `+${pay} dollars — a prize under the canvas` });
          } else {
            g.bus.emit('toast', { big: 'A DUD CRATE', small: 'Old rags and a flat battery. The prize stays buried' });
          }
        }
      } else this.huntHold = Math.max(0, this.huntHold - dt * 2);
    }

    // browsers: wander to targets, pause and browse
    for (let i = 0; i < BROWSERS; i++) {
      if (this.bwalk[i] === 0) {
        this.bpause[i] -= dt;
        if (this.bpause[i] <= 0) { this.pickTarget(i); this.bwalk[i] = 1; }
        this.placePerson(this.browsers, i, this.bx[i], this.bz[i], this.byaw[i], t * 1.2 + this.bphase[i]);
        continue;
      }
      const dx = this.btx[i] - this.bx[i], dz = this.btz[i] - this.bz[i];
      const d = Math.hypot(dx, dz);
      if (d < 0.35) { this.bwalk[i] = 0; this.bpause[i] = 2 + Math.random() * 5; continue; }
      const sp = 0.9 + (i % 3) * 0.25;
      this.bx[i] += (dx / d) * sp * dt; this.bz[i] += (dz / d) * sp * dt;
      this.byaw[i] = Math.atan2(dx, dz);
      this.placePerson(this.browsers, i, this.bx[i], this.bz[i], this.byaw[i], t * 7 + this.bphase[i]);
    }
    this.browsers.instanceMatrix.needsUpdate = true;
    const cam = g.gfx.camera.position;
    for (let v = 0; v < VENDORS; v++) {
      const m = this.vendorModels[v]; if (!m) continue;
      m.object.position.set(this.vx[v], this.groundY, this.vz[v]);
      m.object.rotation.y = this.vyaw[v];
      if ((cam.x - this.vx[v]) ** 2 + (cam.z - this.vz[v]) ** 2 < 14400) { m.locomote(0); m.update(dt); }
    }
    this.position.set(p.x, this.groundY + 2, p.z);
  }

  private haggleStep(stallIdx: number) {
    if (stallIdx < 0) { this.mode = 'none'; return; }
    const g = this.game;
    this.hRound++;
    if (this.hRound < 3) {
      const cut = Math.max(1, Math.round(this.hPrice * (0.18 + Math.random() * 0.12)));
      this.hPrice = Math.max(this.hFloor, this.hPrice - cut);
      return;
    }
    // final round: buy at the last price
    if (g.player.cash < this.hPrice) {
      this.mode = 'none';
      g.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `You need ${this.hPrice} dollars` });
      return;
    }
    g.bus.emit('cash', { amount: -this.hPrice, reason: `flea-market ${KIND_ITEM[this.stalls[stallIdx].kind]}` });
    this.bought++; this.mode = 'none';
    g.bus.emit('toast', { big: 'DEAL DONE', small: `${KIND_ITEM[this.stalls[stallIdx].kind]} for ${this.hPrice} dollars — a bargain` });
  }

  private startHunt() {
    const g = this.game;
    if (g.player.cash < 10) {
      g.bus.emit('toast', { big: 'NEED 10 DOLLARS', small: 'The treasure hunt costs 10 dollars to enter' });
      return;
    }
    g.bus.emit('cash', { amount: -10, reason: 'flea-market treasure hunt' });
    this.mode = 'hunt'; this.hunting = true; this.huntHold = 0;
    this.huntPrize = Math.floor(Math.random() * 8);
    g.bus.emit('toast', { big: 'TREASURE HUNT', small: 'Hold E for 2 seconds on any of the 8 crates' });
  }

  private cancelMode() {
    this.mode = 'none'; this.hunting = false; this.huntHold = 0; this.hStall = -1;
  }
}
