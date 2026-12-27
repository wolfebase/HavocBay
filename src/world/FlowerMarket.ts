/**
 * S112 — The Floating Flower Market. 8 blossom barges in two rows off the east
 * beach (x 350/395, z 630-678, water from city.waterLevel), each with a stall,
 * awning and vendor, plus a pier stall at (262, 600). Petal drift is one
 * Points pool. DO: rent a dinghy at the pier stall (10 dollars, 10 min, via
 * the real Boat system — F boards it), sail to the 4 marked barges and haggle
 * in 3 rounds for a bouquet worth 15-40 dollars; press E at a barge for a
 * 5-minute arranging shift (6 bouquets, hold E 2 s each, 120-250 dollars) or
 * a 5 dollar bouquet (+10 HP). Open 10:00-22:00, string lights at dusk.
 * One merged kit + one InstancedMesh of vendors + one Points draw. No
 * per-frame allocations; skipped beyond 600 m or when closed. Procedural
 * barges only — CC0 GLB fallback is the same procedural kit if a load fails.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Boat, BOAT_DEFS } from '../entities/Boat';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const BARGES: [number, number][] = [[350, 630], [350, 646], [350, 662], [350, 678], [395, 630], [395, 646], [395, 662], [395, 678]];
const PIER: [number, number] = [262, 600];
const CX = 380, CZ = 660, MAX_DIST = 600;
const START = 10, END = 22;
const RENT_COST = 10, RENT_SECS = 600, BOUQUET_COST = 5;
const PETALS = 320;
const COATS = [0xe86a8a, 0x4aa8d8, 0xf2b81e, 0x7ac74f, 0xb45ae8, 0xff8a4a, 0x3ab8a8, 0xf2e6c8];
const BLOOMS = [0xff6ab8, 0xffd23f, 0xff5a4a, 0xb45ae8, 0xffffff, 0xff8ac8, 0x9ad23a];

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

function vendorGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.CylinderGeometry(0.26, 0.34, 1.1, 9); body.translate(0, 0.55, 0); parts.push(tint(flat(body), 0xffffff));
  const apron = new THREE.BoxGeometry(0.44, 0.7, 0.08); apron.translate(0, 0.62, 0.30); parts.push(tint(flat(apron), 0xf2e6c8));
  const head = new THREE.SphereGeometry(0.19, 10, 8); head.translate(0, 1.32, 0); parts.push(tint(flat(head), 0xe8c39a));
  const hat = new THREE.CylinderGeometry(0.30, 0.32, 0.07, 10); hat.translate(0, 1.47, 0); parts.push(tint(flat(hat), 0xffe08a));
  return mergeGeometries(parts, false)!;
}

export class FlowerMarket implements System {
  private group = new THREE.Group();
  private vendors!: THREE.InstancedMesh;
  private vendorModels: CharacterModel[] = [];
  private petals!: THREE.Points;
  private petalPos = new Float32Array(PETALS * 3);
  private petalPhase = new Float32Array(PETALS);
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pBtns: HTMLDivElement;
  private waterY: number[] = [];
  private pierY = -0.6;
  private mode: 'none' | 'menu' | 'haggle' = 'none';
  private hBarge = 0; private hAsk = 0; private hRound = 0;
  private shiftBarge = -1; private shiftDone = 0; private shiftLeft = 0; private holdT = 0;
  private rentedBoat: Boat | null = null;
  private sailingUntil = 0;
  private visited = new Uint8Array(BARGES.length);
  private bouquetsBought = 0; private shiftsDone = 0;
  private wasActive = false; private announced = false;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion(); private euler = new THREE.Euler();
  private pos = new THREE.Vector3(); private scl = new THREE.Vector3(1, 1, 1); private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).flowerMarket = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:440px;max-height:82vh;overflow:auto;background:rgba(46,20,44,.96);border:1px solid #ff9ad0;border-radius:10px;padding:16px 18px;color:#ffe9f4;font-family:Rajdhani,sans-serif;z-index:40;display:none;box-shadow:0 0 34px rgba(255,154,208,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:24px;font-weight:800;letter-spacing:2px;text-align:center;margin-bottom:6px;color:#ffd76a';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:17px;line-height:1.5;text-align:center;min-height:52px';
    this.pBtns = document.createElement('div');
    this.pBtns.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;justify-content:center;margin-top:12px';
    const close = document.createElement('button');
    close.textContent = 'CLOSE';
    close.style.cssText = 'display:block;margin:12px auto 0;padding:7px 22px;background:#5e2a52;color:#ffe9f4;border:1px solid #ff9ad0;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
    close.addEventListener('click', () => this.closePanel());
    this.panel.append(this.pTitle, this.pBody, this.pBtns, close);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.group.name = 'flower-market';
    this.game.gfx.scene.add(this.group);
    for (const [x, z] of BARGES) this.waterY.push(this.waterAt(x, z));
    this.pierY = this.waterAt(PIER[0], PIER[1]);
    this.buildKit();
    this.buildVendors();
    this.buildPetals();
  }

  private waterAt(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch { /* sea fallback */ }
    return -0.6;
  }
  private open() { const h = this.game.gfx.timeOfDay; return h >= START && h < END; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private heal(n: number) { const p = this.game.player; p.health = Math.min((p as any).maxHealth ?? 100, p.health + n); }
  private pay(n: number, reason: string) { this.game.bus.emit('cash', { amount: n, reason }); }

  debug() {
    const boats = (this.game as any).boats;
    return {
      active: this.wasActive, visible: this.group.visible, barges: BARGES.length,
      sailing: !!this.rentedBoat && boats?.active === this.rentedBoat && this.game.time < this.sailingUntil,
      rented: this.game.time < this.sailingUntil, visited: this.visited.reduce((a, v) => a + v, 0),
      bouquets: this.bouquetsBought, shifts: this.shiftDone, shiftsDone: this.shiftsDone,
      mode: this.mode, shift: this.shiftBarge, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private buildKit() {
    const rng = mulberry32(112112);
    const parts: THREE.BufferGeometry[] = [];
    BARGES.forEach(([bx, bz], bi) => {
      const wy = this.waterY[bi], deck = wy + 0.9, hullCol = [0x2a6f5a, 0xc83a4a, 0x2a5aa8, 0xe8a03a][bi % 4];
      const hull = new THREE.BoxGeometry(4.6, 1.1, 11); hull.translate(bx, wy + 0.35, bz); parts.push(tint(flat(hull), hullCol));
      const bow = new THREE.BoxGeometry(4.6, 1.1, 1.4); bow.rotateY(0.35); bow.translate(bx, wy + 0.35, bz + 6.2); parts.push(tint(flat(bow), hullCol));
      const stern = new THREE.BoxGeometry(4.6, 1.1, 1.2); stern.translate(bx, wy + 0.35, bz - 6.0); parts.push(tint(flat(stern), hullCol));
      const deckTop = new THREE.BoxGeometry(4.2, 0.14, 10.6); deckTop.translate(bx, deck, bz); parts.push(tint(flat(deckTop), 0xc8a878));
      for (const s of [-1, 1]) { const rail = new THREE.BoxGeometry(0.12, 0.5, 10.6); rail.translate(bx + s * 2.1, deck + 0.3, bz); parts.push(tint(flat(rail), 0x6a4a2a)); }
      // stall counter + canopy
      const counter = new THREE.BoxGeometry(3.2, 0.9, 1.0); counter.translate(bx, deck + 0.45, bz - 2.6); parts.push(tint(flat(counter), 0x8a6238));
      const cloth = new THREE.BoxGeometry(3.4, 0.1, 1.2); cloth.translate(bx, deck + 0.92, bz - 2.6); parts.push(tint(flat(cloth), BLOOMS[bi % BLOOMS.length]));
      for (const dx of [-1.5, 1.5]) for (const dz of [-3.3, -1.9]) {
        const post = new THREE.CylinderGeometry(0.06, 0.06, 2.1, 6); post.translate(bx + dx, deck + 1.15, bz + dz); parts.push(tint(flat(post), 0x5e4426));
      }
      const roof = new THREE.BoxGeometry(3.8, 0.08, 2.0); roof.rotateZ(0.06); roof.translate(bx, deck + 2.25, bz - 2.6); parts.push(tint(flat(roof), [0xff6ab8, 0xffd23f, 0x6ad2ff][bi % 3]));
      // flower buckets + crates along the counter
      for (let k = 0; k < 5; k++) {
        const fx = bx - 1.3 + k * 0.65, fz = bz - 2.6 + ((k % 2) ? 0.45 : -0.45);
        const bucket = new THREE.CylinderGeometry(0.22, 0.18, 0.4, 8); bucket.translate(fx, deck + 1.15, fz); parts.push(tint(flat(bucket), 0x3a6a8a));
        for (let b = 0; b < 4; b++) {
          const bloom = new THREE.SphereGeometry(0.11, 7, 6); bloom.translate(fx + (rng() - 0.5) * 0.2, deck + 1.38 + rng() * 0.1, fz + (rng() - 0.5) * 0.2);
          parts.push(tint(flat(bloom), BLOOMS[Math.floor(rng() * BLOOMS.length)]));
        }
      }
      for (let k = 0; k < 3; k++) {
        const crate = new THREE.BoxGeometry(0.85, 0.45, 0.85); crate.translate(bx + (k % 2 ? 1.2 : -1.2), deck + 0.23 + (k > 1 ? 0.45 : 0), bz + 3.2 + k * 0.6); parts.push(tint(flat(crate), 0x9a7a4a));
      }
      // string lights: warm bulbs along the roof edge (bright vertex colour, glows at dusk via night fill)
      for (let k = 0; k <= 6; k++) {
        const bulb = new THREE.SphereGeometry(0.09, 6, 5); bulb.translate(bx - 1.8 + k * 0.6, deck + 2.05 - Math.sin((k / 6) * Math.PI) * 0.25, bz - 1.7);
        parts.push(tint(flat(bulb), 0xffd76a));
      }
      // marked-barge ring (first 4): a floating gold ring at the bow
      if (bi < 4) {
        const ring = new THREE.TorusGeometry(1.3, 0.09, 7, 20); ring.rotateX(Math.PI / 2); ring.translate(bx, wy + 0.25, bz + 8.4);
        parts.push(tint(flat(ring), 0xffd23f));
      }
    });
    // pier stall: platform, counter, canopy, crates, sign board
    const wy = this.pierY, deck = wy + 0.55;
    const plat = new THREE.BoxGeometry(7, 0.4, 4.5); plat.translate(PIER[0], deck - 0.2, PIER[1]); parts.push(tint(flat(plat), 0x7a5a38));
    const pc = new THREE.BoxGeometry(5, 0.9, 1.0); pc.translate(PIER[0], deck + 0.45, PIER[1] - 1.2); parts.push(tint(flat(pc), 0x8a6238));
    const pcloth = new THREE.BoxGeometry(5.2, 0.1, 1.2); pcloth.translate(PIER[0], deck + 0.92, PIER[1] - 1.2); parts.push(tint(flat(pcloth), 0xff6ab8));
    for (const dx of [-2.4, 2.4]) for (const dz of [-2.0, -0.4]) {
      const post = new THREE.CylinderGeometry(0.06, 0.06, 2.1, 6); post.translate(PIER[0] + dx, deck + 1.15, PIER[1] + dz); parts.push(tint(flat(post), 0x5e4426));
    }
    const proom = new THREE.BoxGeometry(5.6, 0.08, 2.6); proom.translate(PIER[0], deck + 2.25, PIER[1] - 1.2); parts.push(tint(flat(proom), 0xffd23f));
    for (let k = 0; k < 4; k++) {
      const crate = new THREE.BoxGeometry(0.85, 0.45, 0.85); crate.translate(PIER[0] - 2.4 + k * 1.6, deck + 0.23, PIER[1] + 1.3); parts.push(tint(flat(crate), 0x9a7a4a));
      const bloom = new THREE.SphereGeometry(0.13, 7, 6); bloom.translate(PIER[0] - 2.4 + k * 1.6, deck + 0.55, PIER[1] + 1.3); parts.push(tint(flat(bloom), BLOOMS[k % BLOOMS.length]));
    }
    const sign = new THREE.BoxGeometry(4.6, 0.7, 0.08); sign.translate(PIER[0], deck + 2.0, PIER[1] + 0.1); parts.push(tint(flat(sign), 0x6a2a52));
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }));
    mesh.name = 'flower-market-kit'; mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  private buildVendors() {
    const rng = mulberry32(112113);
    this.vendors = new THREE.InstancedMesh(vendorGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 }), BARGES.length + 1);
    this.vendors.name = 'flower-market-vendors'; this.vendors.frustumCulled = false;
    this.vendors.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < BARGES.length + 1; i++) {
      this.col.setHex(COATS[Math.floor(rng() * COATS.length)]);
      this.vendors.setColorAt(i, this.col);
    }
    if (this.vendors.instanceColor) this.vendors.instanceColor.needsUpdate = true;
    this.vendors.visible = false;
    this.group.add(this.vendors);
    for (let i = 0; i < BARGES.length + 1; i++) {
      let seed = (i + 1) * 104729;
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      const look = randomLook('casual', i % 2 === 1, () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; });
      look.top = COATS[i % COATS.length]; look.hat = 'cap'; look.hatColor = 0xffe08a; look.jacket = null;
      m.applyLook(look);
      m.object.position.set(BARGES[Math.min(i, BARGES.length - 1)][0], 0, BARGES[Math.min(i, BARGES.length - 1)][1]);
      this.group.add(m.object);
      this.vendorModels.push(m);
    }
  }

  private buildPetals() {
    const rng = mulberry32(112114);
    for (let i = 0; i < PETALS; i++) {
      this.petalPos[i * 3] = 335 + rng() * 90; this.petalPos[i * 3 + 1] = 0.5 + rng() * 4; this.petalPos[i * 3 + 2] = 612 + rng() * 85;
      this.petalPhase[i] = rng() * Math.PI * 2;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.petalPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.petals = new THREE.Points(geo, new THREE.PointsMaterial({ size: 0.22, color: 0xffc8e0, transparent: true, opacity: 0.9, depthWrite: false, sizeAttenuation: true }));
    this.petals.name = 'flower-market-petals'; this.petals.frustumCulled = false; this.petals.renderOrder = 4;
    this.group.add(this.petals);
  }

  private showPanel(title: string, body: string) {
    this.pTitle.textContent = title; this.pBody.textContent = body;
    this.pBtns.innerHTML = ''; this.panel.style.display = 'block';
  }
  private closePanel() { if (this.shiftBarge >= 0) return; this.mode = 'none'; this.panel.style.display = 'none'; }
  private btn(label: string, fn: () => void) {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'padding:8px 16px;background:#5e2a52;color:#ffe9f4;border:1px solid #ff9ad0;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
    b.addEventListener('click', fn);
    this.pBtns.appendChild(b);
  }
  private healToast(text: string) { this.game.bus.emit('toast', { big: text, small: 'Bouquet petals, fresh from the barges' }); }

  private openMenu(kind: 'pier' | 'barge', idx: number) {
    this.mode = 'menu';
    if (kind === 'pier') {
      this.showPanel('FLOWER MARKET — PIER STALL', `Rent a dinghy for ${RENT_COST} dollars (10 min) and sail to the 4 gold-ringed barges, or buy a bouquet for ${BOUQUET_COST} dollars.`);
      this.btn(`RENT DINGHY · ${RENT_COST}`, () => this.rentBoat());
      this.btn(`BOUQUET · ${BOUQUET_COST}`, () => { if (this.buyBouquet()) this.closePanel(); });
    } else {
      this.showPanel(`BLOSSOM BARGE ${idx + 1}`, 'Haggle for a bouquet, start a 5-minute arranging shift, or buy a bouquet straight off the stall.');
      this.btn('HAGGLE', () => this.openHaggle(idx));
      this.btn('ARRANGING SHIFT', () => { this.closePanel(); this.startShift(idx); });
      this.btn(`BOUQUET · ${BOUQUET_COST}`, () => { if (this.buyBouquet()) this.closePanel(); });
    }
  }
  private buyBouquet(): boolean {
    if (this.game.player.cash < BOUQUET_COST) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `A bouquet is ${BOUQUET_COST} dollars` }); return false; }
    this.pay(-BOUQUET_COST, 'flower bouquet'); this.heal(10); this.bouquetsBought++; this.healToast('BOUQUET BOUGHT'); return true;
  }
  private openHaggle(idx: number) {
    this.mode = 'haggle'; this.hBarge = idx; this.hRound = 0;
    this.hAsk = Math.round((30 + Math.random() * 20) / 5) * 5; // 30-50, offers land at 15-40
    this.renderHaggle(`Round 1 of 3 — vendor asks ${this.hAsk} dollars. Offer 5-20 under asking.`);
  }
  private renderHaggle(body: string) {
    this.showPanel(`BLOSSOM BARGE ${this.hBarge + 1} — HAGGLE`, body);
    for (const d of [20, 15, 10, 5]) this.btn(`Offer ${this.hAsk - d}`, () => this.haggleOffer(d));
  }
  private haggleOffer(d: number) {
    this.hRound++;
    const offer = this.hAsk - d;
    if (offer >= Math.round(this.hAsk * 0.85)) {
      if (this.game.player.cash < offer) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `That offer needs ${offer} dollars` }); this.closePanel(); return; }
      this.pay(-offer, 'haggle bouquet'); this.heal(5); this.bouquetsBought++;
      this.game.bus.emit('toast', { big: 'DEAL!', small: `-${offer} dollars for a ${this.hAsk - offer === 0 ? 'fresh' : 'hand-tied'} bouquet` });
      this.closePanel(); return;
    }
    if (this.hRound >= 3) { this.game.bus.emit('toast', { big: 'VENDOR WALKS AWAY', small: 'Three rejections — try another barge' }); this.closePanel(); return; }
    this.hAsk = Math.max(15, Math.round(this.hAsk * (1 - (0.10 + Math.random() * 0.20)) / 5) * 5);
    this.renderHaggle(`Rejected. Round ${this.hRound + 1} of 3 — counter at ${this.hAsk} dollars.`);
  }

  private rentBoat() {
    if (this.game.time < this.sailingUntil) { this.game.bus.emit('toast', { big: 'DINGHY RENTED', small: `${Math.ceil(this.sailingUntil - this.game.time)} s left on your rental` }); this.closePanel(); return; }
    if (this.game.player.cash < RENT_COST) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Renting a dinghy is ${RENT_COST} dollars` }); return; }
    let spot: THREE.Vector3 | null = null;
    for (let z = 605; z < 690 && !spot; z += 3) {
      try { if (this.game.city.isWater(298, z)) spot = new THREE.Vector3(298, this.waterAt(298, z), z); } catch { /* keep scanning */ }
    }
    if (!spot) { this.game.bus.emit('toast', { big: 'NO OPEN WATER', small: 'No mooring spot found near the market' }); return; }
    try {
      const def = BOAT_DEFS.find((d) => d.id === 'row') ?? BOAT_DEFS[0];
      const boat = new Boat(this.game, def, spot, Math.PI / 2);
      const boats = (this.game as any).boats;
      if (boats && Array.isArray(boats.boats) && !boats.boats.includes(boat)) boats.boats.push(boat);
      this.rentedBoat = boat;
    } catch (e) { console.warn('flower market boat rental failed', e); }
    this.pay(-RENT_COST, 'dinghy rental');
    this.sailingUntil = this.game.time + RENT_SECS;
    this.visited.fill(0);
    this.game.bus.emit('toast', { big: 'DINGHY RENTED', small: 'Press F beside the dinghy to board — sail to the 4 gold rings (10 min)' });
    this.closePanel();
  }

  private startShift(idx: number) {
    this.shiftBarge = idx; this.shiftDone = 0; this.shiftLeft = 300; this.holdT = 0;
    this.game.bus.emit('toast', { big: 'ARRANGING SHIFT', small: `Hold E at barge ${idx + 1} for 2 s, 6 bouquets in order` });
  }
  private endShift(pay: boolean) {
    const done = this.shiftDone, bi = this.shiftBarge;
    this.shiftBarge = -1; this.shiftDone = 0; this.holdT = 0;
    if (pay && done >= 6) {
      const amount = Math.round(120 + Math.random() * 130);
      this.shiftsDone++; this.pay(amount, 'flower arranging shift');
      this.game.bus.emit('toast', { big: 'SHIFT DONE', small: `All 6 bouquets arranged: +${amount} dollars` });
    } else if (pay) this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `Only ${done}/6 bouquets — no pay` });
    else this.game.bus.emit('toast', { big: 'SHIFT ABANDONED', small: 'The vendor unties her apron' });
    void bi;
  }

  private updateShift(dt: number) {
    this.shiftLeft -= dt;
    if (this.shiftLeft <= 0) { this.endShift(true); return; }
    const b = BARGES[this.shiftBarge];
    const near = this.dist(b[0], b[1]) < 7;
    if (near && this.game.input.down('KeyE')) {
      this.holdT += dt;
      if (this.holdT >= 2) {
        this.shiftDone++; this.holdT = 0;
        this.game.bus.emit('toast', { big: `BOUQUET ${this.shiftDone}/6`, small: this.shiftDone < 6 ? 'Next bouquet — hold E again' : 'Shift complete!' });
        if (this.shiftDone >= 6) { this.endShift(true); return; }
      }
    } else this.holdT = Math.max(0, this.holdT - dt * 2);
    this.hint.textContent = `ARRANGING ${this.shiftDone}/6 — HOLD E at the barge · ${Math.ceil(this.shiftLeft)} s left`;
    this.hint.style.opacity = '1';
  }

  private updateVendors(t: number, dt = 0) {
    const cam = this.game.gfx.camera.position;
    for (let i = 0; i < BARGES.length; i++) {
      const m = this.vendorModels[i]; if (!m) continue;
      const x = BARGES[i][0] - 1.7, z = BARGES[i][1] - 2.6;
      m.object.position.set(x, this.waterY[i] + 0.9 + Math.sin(t * 0.9 + i * 1.7) * 0.05, z);
      m.object.rotation.y = Math.PI / 2 + Math.sin(t * 0.5 + i) * 0.25;
      if ((cam.x - x) ** 2 + (cam.z - z) ** 2 < 14400) { m.locomote(0); m.update(dt); }
    }
    const pier = this.vendorModels[BARGES.length];
    if (pier) {
      pier.object.position.set(PIER[0], this.pierY + 0.55, PIER[1] - 1.2);
      pier.object.rotation.y = Math.PI + Math.sin(t * 0.4) * 0.2;
      if ((cam.x - PIER[0]) ** 2 + (cam.z - PIER[1]) ** 2 < 14400) { pier.locomote(0); pier.update(dt); }
    }
  }

  private updatePetals(dt: number, t: number) {
    const a = this.petals.geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < PETALS; i++) {
      let x = this.petalPos[i * 3], y = this.petalPos[i * 3 + 1], z = this.petalPos[i * 3 + 2];
      x += (0.55 + 0.25 * Math.sin(t * 0.7 + this.petalPhase[i])) * dt;
      z += Math.sin(t * 0.9 + this.petalPhase[i] * 2) * 0.35 * dt;
      y -= 0.22 * dt;
      if (y < 0.2 || x > 430) { x = 335; y = 1.5 + (this.petalPhase[i] % 1) * 3.5; z = 612 + (this.petalPhase[i] * 37) % 85; }
      this.petalPos[i * 3] = x; this.petalPos[i * 3 + 1] = y; this.petalPos[i * 3 + 2] = z;
    }
    a.array.set(this.petalPos); a.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const nearMarket = Math.hypot(p.x - CX, p.z - CZ) < MAX_DIST;
    const nearPier = this.dist(PIER[0], PIER[1]) < MAX_DIST;
    this.group.visible = nearMarket || nearPier;
    if (!this.group.visible) { this.wasActive = false; this.hint.style.opacity = '0'; return; }
    this.wasActive = this.open();
    if (!this.announced && nearPier) { this.announced = true; g.bus.emit('toast', { big: 'FLOATING FLOWER MARKET', small: 'Rent a dinghy at the pier stall — haggle on the barges' }); }
    if (this.shiftBarge >= 0) {
      if (Math.hypot(p.x - CX, p.z - CZ) > MAX_DIST || !this.open()) { this.endShift(false); return; }
      this.updateShift(dt);
      this.updateVendors(g.time, dt);
      return;
    }
    if (!this.open()) {
      this.hint.textContent = 'FLOATING FLOWER MARKET — CLOSED (10:00-22:00)';
      this.hint.style.opacity = (nearMarket || nearPier) && this.dist(PIER[0], PIER[1]) < 40 ? '1' : '0';
      this.updateVendors(g.time, dt);
      return;
    }
    // marked-barge visits while sailing
    const boats = (g as any).boats;
    const sailing = !!this.rentedBoat && boats?.active === this.rentedBoat && g.time < this.sailingUntil;
    if (sailing) {
      for (let i = 0; i < 4; i++) if (!this.visited[i] && this.dist(BARGES[i][0], BARGES[i][1]) < 10) {
        this.visited[i] = 1;
        g.bus.emit('toast', { big: `MARKED BARGE ${i + 1}/4`, small: `${this.visited.slice(0, 4).reduce((a, v) => a + v, 0)}/4 visited — press E beside a barge to haggle` });
      }
      for (let i = 0; i < 4; i++) if (!this.visited[i]) g.frameBlips.push({ x: BARGES[i][0], z: BARGES[i][1], color: '#ffd23f', size: 2 });
    } else if (g.time >= this.sailingUntil && this.rentedBoat) { this.sailingUntil = 0; }
    this.updateVendors(g.time, dt);
    this.updatePetals(dt, g.time);
    const inBoat = !!boats?.active;
    // nearest interactable: pier stall, then barges
    let target: { kind: 'pier' | 'barge'; idx: number; d: number } | null = null;
    const pd = this.dist(PIER[0], PIER[1]);
    if (pd < 5) target = { kind: 'pier', idx: -1, d: pd };
    const reach = inBoat ? 8 : 5;
    for (let i = 0; i < BARGES.length; i++) {
      const d = this.dist(BARGES[i][0], BARGES[i][1]);
      if (d < reach && (!target || d < target.d)) target = { kind: 'barge', idx: i, d };
    }
    this.hint.textContent = target
      ? target.kind === 'pier' ? 'E — Pier stall: rent a dinghy / buy a bouquet' : `E — Blossom barge ${target.idx + 1}: haggle / arranging shift`
      : sailing ? 'Sailing the flower market — head for the gold rings' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (this.mode !== 'none') return;
    if (!target || g.player.vehicle) return;
    if (g.input.pressed('KeyE')) this.openMenu(target.kind, target.idx);
  }
}
