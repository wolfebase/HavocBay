/**
 * S277 - The Grand Food Crawl. Eat your way across Havoc Bay in one afternoon.
 * 8 food stops (gelateria, bakery, diner, oyster bar, kebab yard, fish
 * market, brewery, farmers market), each with a glowing tasting flag and a
 * 12-ped queue. Press E at the gelateria door, 11:00-15:00, for a 20 dollar
 * crawl pass and a 45 real-minute clock; hold E for 2 s at each stop to taste
 * (+20 HP). All 8 pays 200-450 dollars scaled by time left, plus a 100
 * dollar golden-dish bonus at one random stop. One crawl per in-game day.
 * Stop doors fall back to the fixed doors listed in the backlog item;
 * interiorSpots() is consulted first when a matching spot exists.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { interiorSpots } from '../world/Interiors';

const ENTRY = 20;
const TIME_LIMIT = 45 * 60;
const HOLD_TIME = 2;
const START = { x: 135, z: 175.5 }; // the pavement before the gelateria's block
const OPEN = 11, CLOSE = 15;

interface StopDef { name: string; dish: string; x: number; z: number; color: number; }
const FALLBACK: StopDef[] = [
  { name: 'Scoop & Sail Gelateria', dish: 'Mango swirl cone', x: 123, z: 197, color: 0xff4a9a },
  { name: 'Golden Crust Bakery', dish: 'Brown-butter croissant', x: -24, z: -198, color: 0xd8a838 },
  { name: 'Starlite Diner', dish: 'Bay classic burger', x: -104, z: -99.5, color: 0xb0202a },
  { name: 'Cinder & Ember Oyster Bar', dish: 'Dozen on crushed ice', x: 26, z: -110, color: 0x3dd6c8 },
  { name: 'Rustbucket Kebab Yard', dish: 'Charred skewer platter', x: 525, z: -254, color: 0xff7a1a },
  { name: 'Tidewater Fish Market', dish: 'Smoked bay trout', x: -287, z: 33, color: 0x2e9e5b },
  { name: 'Rust Docks Brewery', dish: 'House amber pour', x: -382, z: 462, color: 0xc86a1e },
  { name: 'Saturday Rows Farmers Market', dish: 'Honey-roast pear', x: -123, z: 377, color: 0x9dff4a },
];
// interiorSpots ids for the original six rooms; food rooms added later use
// the fixed doors above. Only the diner has a registry entry.
const REGISTRY: Record<string, string> = { 'Starlite Diner': 'diner' };

const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0, hex = 0xffffff) {
  g.rotateY(ry); g.translate(x, y, z); return tint(flat(g), hex);
}

export class FoodCrawl implements System {
  private group = new THREE.Group();
  private hint: HTMLDivElement; private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = '';
  private stops: StopDef[] = FALLBACK.map((s) => ({ ...s }));
  private tasted: boolean[] = new Array(8).fill(false);
  private flags!: THREE.InstancedMesh;
  private queueMesh!: THREE.Mesh;
  private queueGroup = new THREE.Group();
  private active = false;
  private timeLeft = 0; private holdIdx = -1; private holdT = 0;
  private goldenIdx = 0; private bonusLost = false;
  private dayCount = 0; private lastTod = 0; private doneDay = -1;
  private wasVisible = false;
  private readonly mat = new THREE.Matrix4(); private readonly quat = new THREE.Quaternion();
  private readonly euler = new THREE.Euler(); private readonly pos = new THREE.Vector3();
  private readonly scl = new THREE.Vector3(1, 1, 1); private readonly tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).foodCrawl = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ffd23f;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.resolveDoors();
    this.goldenIdx = Math.floor(Math.random() * this.stops.length);
    this.buildFlags(); this.buildQueues();
    this.group.add(this.queueGroup);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    game.bus.on('playerDied', () => this.abort());
  }

  private resolveDoors() {
    try {
      for (const spot of interiorSpots()) {
        const def = FALLBACK.find((d) => d.name === spot.name || REGISTRY[d.name] === spot.id);
        if (def && spot.door) {
          const s = this.stops[FALLBACK.indexOf(def)];
          s.x = spot.door[0]; s.z = spot.door[2];
        }
      }
    } catch { /* registry not ready yet - fixed doors stand */ }
  }

  debug() {
    return { active: this.active, visible: this.group.visible,
      stops: this.tasted.filter(Boolean).length, tasting: this.holdIdx >= 0,
      hold: +this.holdT.toFixed(2), timeLeft: Math.max(0, Math.round(this.timeLeft)),
      golden: this.stops[this.goldenIdx]?.name ?? '', bonusLost: this.bonusLost,
      open: this.open(), day: this.dayCount };
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private nearestStop() {
    let best = -1, bd = Infinity;
    for (let i = 0; i < this.stops.length; i++) { const d = this.dist(this.stops[i].x, this.stops[i].z); if (d < bd) { bd = d; best = i; } }
    return { idx: best, d: bd };
  }

  private buildFlags() {
    const geos: THREE.BufferGeometry[] = [
      part(new THREE.CylinderGeometry(0.07, 0.09, 3.2, 6), 0, 1.6, 0, 0, 0x8a9098),
      part(new THREE.BoxGeometry(1.3, 0.7, 0.06), 0.7, 2.75, 0, 0, 0xffd23f),
      part(new THREE.SphereGeometry(0.14, 10, 8), 0, 3.28, 0, 0, 0xffd23f),
    ];
    this.flags = new THREE.InstancedMesh(mergeGeometries(geos, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, emissive: 0x442200, emissiveIntensity: 0.6 }), this.stops.length);
    this.flags.name = 'foodcrawl-flags'; this.flags.frustumCulled = false;
    this.flags.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < this.stops.length; i++) this.setFlag(i);
    this.group.add(this.flags);
  }

  private setFlag(i: number) {
    const s = this.stops[i];
    this.euler.set(0, Math.atan2(s.x, s.z), 0); this.quat.setFromEuler(this.euler);
    this.pos.set(s.x + 1.6, 0, s.z + 1.6);
    this.mat.compose(this.pos, this.quat, this.scl); this.flags.setMatrixAt(i, this.mat);
    const done = this.tasted[i];
    this.flags.setColorAt(i, this.tmp.setHex(done ? 0x3dff7a : i === this.goldenIdx ? 0xff5ad0 : s.color));
  }

  private buildQueues() {
    const geos: THREE.BufferGeometry[] = [];
    const cols = [0xffd23f, 0x2ee6ff, 0xff4fd8, 0x3dff7a, 0xff7a1a, 0xf2ead8];
    for (const s of this.stops) {
      for (let k = 0; k < 12; k++) {
        const ox = (k % 4) * 1.1 - 1.65, oz = 2.6 + Math.floor(k / 4) * 1.1;
        const c = cols[(k + Math.round(s.x)) % cols.length];
        geos.push(part(new THREE.BoxGeometry(0.42, 0.62, 0.26), s.x + ox, 1.05, s.z + oz, 0, c));
        geos.push(part(new THREE.SphereGeometry(0.15, 8, 6), s.x + ox, 1.55, s.z + oz, 0, 0xc98f6b));
        geos.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), s.x + ox - 0.13, 0.42, s.z + oz, 0, 0x2b3a55));
        geos.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), s.x + ox + 0.13, 0.42, s.z + oz, 0, 0x2b3a55));
      }
    }
    this.queueMesh = new THREE.Mesh(mergeGeometries(geos, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }));
    this.queueMesh.name = 'foodcrawl-queues'; this.queueMesh.frustumCulled = false;
    this.queueGroup.add(this.queueMesh);
  }

  private start() {
    const g = this.game;
    if (g.player.cash < ENTRY) { g.hud?.toast('GRAND FOOD CRAWL', `The pass is ${ENTRY} dollars`, 2.5); return; }
    if (this.doneDay === this.dayCount) { g.hud?.toast('GRAND FOOD CRAWL', 'Already crawled today - come back tomorrow', 2.5); return; }
    g.bus.emit('cash', { amount: -ENTRY, reason: 'food crawl pass' });
    this.tasted.fill(false); this.active = true; this.timeLeft = TIME_LIMIT;
    this.holdIdx = -1; this.holdT = 0; this.bonusLost = false;
    this.goldenIdx = Math.floor(Math.random() * this.stops.length);
    for (let i = 0; i < this.stops.length; i++) this.setFlag(i);
    if (this.flags.instanceColor) this.flags.instanceColor.needsUpdate = true;
    g.bus.emit('mission', { kind: 'start', id: 'food-crawl', text: 'The Grand Food Crawl' });
    g.hud?.toast('GRAND FOOD CRAWL!', `8 stops · 45 minutes · golden dish at ${this.stops[this.goldenIdx].name}`, 3.5);
    this.setHud('');
  }

  private taste(i: number) {
    const g = this.game, s = this.stops[i];
    this.tasted[i] = true; this.holdIdx = -1; this.holdT = 0;
    g.player.health = Math.min(100, g.player.health + 20);
    this.setFlag(i);
    if (this.flags.instanceColor) this.flags.instanceColor.needsUpdate = true;
    g.bus.emit('mission', { kind: 'checkpoint', id: 'food-crawl', text: `${s.name} - ${s.dish}` });
    if (i === this.goldenIdx) {
      g.bus.emit('cash', { amount: 100, reason: 'golden dish' });
      g.hud?.toast('GOLDEN DISH! +100 dollars', `${s.name} - ${s.dish} · +20 HP`, 3);
    } else {
      g.hud?.toast(`${s.name} · ${this.tasted.filter(Boolean).length}/8`, `${s.dish} · +20 HP`, 2.5);
    }
    if (this.tasted.every(Boolean)) this.finish();
  }

  private finish() {
    const g = this.game;
    const frac = Math.max(0, this.timeLeft / TIME_LIMIT);
    const prize = Math.round(200 + 250 * frac * (this.bonusLost ? 0.5 : 1));
    this.doneDay = this.dayCount;
    g.bus.emit('cash', { amount: prize, reason: 'food crawl prize' });
    g.bus.emit('mission', { kind: 'pass', id: 'food-crawl', text: `Food Crawl complete in ${Math.max(0, TIME_LIMIT - this.timeLeft).toFixed(0)}s` });
    g.hud?.toast(`CRAWL COMPLETE! +${prize} dollars`, this.bonusLost ? 'No clock bonus - you wandered off' : `Finished with ${Math.round(this.timeLeft / 60)} min to spare`, 4);
    this.active = false; this.setHud(''); this.setHint('');
  }

  private abort() { if (!this.active) return; this.active = false; this.holdIdx = -1; this.holdT = 0; this.setHud(''); this.setHint(''); }

  private setHint(text: string) { if (text === this.lastHint) return; this.lastHint = text; this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }
  private setHud(text: string) { if (text === this.lastHud) return; this.lastHud = text; this.hud.textContent = text; this.hud.style.opacity = text ? '1' : '0'; }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game;
    const tod = g.gfx.timeOfDay;
    if (this.lastTod > tod + 12) this.dayCount++;
    this.lastTod = tod;
    const { idx: nearIdx, d: nearD } = this.nearestStop();
    const vis = nearD < 600 || this.active;
    if (this.wasVisible !== vis) { this.wasVisible = vis; this.group.visible = vis; if (!vis && !this.active) this.setHint(''); }
    if (!vis) return;
    // Queue bob only when the player is near some stop (perf budget).
    this.queueGroup.position.y = nearD < 120 ? Math.sin(g.time * 2.1) * 0.03 : 0;

    if (!this.active) {
      if (g.dead || g.autopilot.active) { this.setHint(''); return; }
      if (nearIdx === 0 && nearD < 5 && !g.player.vehicle) {
        this.setHint(this.open()
          ? `E - GRAND FOOD CRAWL · ${ENTRY} dollars · 8 stops · 45 min${this.doneDay === this.dayCount ? ' (done today)' : ''}`
          : `GRAND FOOD CRAWL - CLOSED (11:00-15:00)`);
        if (this.open() && g.input.pressed('KeyE')) this.start();
      } else this.setHint('');
      return;
    }
    if (g.input.pressed('KeyX')) { this.abort(); g.hud?.toast('FOOD CRAWL ABORTED', '', 2); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      this.active = false; this.setHud(''); this.setHint('');
      g.bus.emit('mission', { kind: 'fail', id: 'food-crawl', text: 'ran out of time' });
      g.hud?.toast('CRAWL TIME UP', `You tasted ${this.tasted.filter(Boolean).length} of 8 stops`, 3);
      return;
    }
    // Walking far from a stop during a hold keeps a completed taste but
    // forfeits the clock bonus; stepping away mid-hold resets the hold.
    if (nearD > 20 && !this.bonusLost && this.holdIdx >= 0) { this.bonusLost = true; this.holdIdx = -1; this.holdT = 0; }
    if (nearIdx >= 0 && nearD < 3.2 && !this.tasted[nearIdx] && !g.player.vehicle) {
      if (g.input.down('KeyE')) {
        if (this.holdIdx !== nearIdx) { this.holdIdx = nearIdx; this.holdT = 0; }
        this.holdT += dt;
        this.setHint(`TASTING ${this.stops[nearIdx].dish} ... ${this.holdT.toFixed(1)}/${HOLD_TIME}s`);
        if (this.holdT >= HOLD_TIME) this.taste(nearIdx);
      } else { this.holdIdx = -1; this.holdT = 0; this.setHint(`HOLD E - Taste the ${this.stops[nearIdx].dish}`); }
    } else {
      this.holdIdx = -1; this.holdT = 0;
      const next = this.stops.findIndex((_, i) => !this.tasted[i]);
      this.setHint(next >= 0 && nearD < 12 ? `HOLD E - Taste the ${this.stops[next].dish} at ${this.stops[next].name}` : '');
    }
    // Re-colour flags each frame so the golden stop stays distinct.
    for (let i = 0; i < this.stops.length; i++) if (!this.tasted[i]) this.setFlag(i);
    if (this.flags.instanceMatrix) this.flags.instanceMatrix.needsUpdate = true;
    if (this.flags.instanceColor) this.flags.instanceColor.needsUpdate = true;
    const nextIdx = this.stops.findIndex((_, i) => !this.tasted[i]);
    if (nextIdx >= 0) {
      const s = this.stops[nextIdx];
      if (this.dist(s.x, s.z) < 300) g.frameBlips.push({ x: s.x, z: s.z, color: nextIdx === this.goldenIdx ? '#ff5ad0' : '#ffd23f' });
    }
    const mm = Math.floor(this.timeLeft / 60), ss = Math.floor(this.timeLeft % 60);
    this.setHud(`GRAND FOOD CRAWL · ${this.tasted.filter(Boolean).length}/8 TASTED\n${mm}:${String(ss).padStart(2, '0')} LEFT${this.bonusLost ? ' · NO CLOCK BONUS' : ''}\nX to abort`);
  }
}
