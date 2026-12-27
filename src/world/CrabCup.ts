/**
 * S755 - Crab Cup: low tide, top shell.
 * At the low-tide flats (fallback (520, -155) on the east beach, hours 06:00-10:00, or while
 * game.feature('LowTide') reports an active tide) an interact.offer starts a
 * 4-minute crab race: 5 blipped rings in order, hold to work 1 s to coax each
 * crab to the next ring, each pays PAY.petty, finishing pays PAY.gig. A
 * burrower (40% per ring, guaranteed once) digs in - hold 1 s to coax it out
 * or lose that ring. A seagull steals a snack once (20% per ring): chase it
 * off for double pay on that ring. One inst ring batch, 5 crab wrangler peds,
 * one blip. Visible from far: pulsing gold ring + crabs hop along the course.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 520, CZ = -155;
const RACE_SECONDS = 240;
const NEAR = 600;
const RINGS: { x: number; z: number }[] = [
  { x: 520, z: -155 }, { x: 530, z: -168 }, { x: 509, z: -182 },
  { x: 530, z: -196 }, { x: 520, z: -210 },
];
const COL_DONE = new THREE.Color(0x3cdc5a);
const COL_CUR = new THREE.Color(0xffd23f);
const COL_NEXT = new THREE.Color(0x3a8ad8);
const COL_BAD = new THREE.Color(0xff5a3a);

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}
function crabGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  part(parts, new THREE.SphereGeometry(1, 10, 6).scale(0.42, 0.16, 0.34), 0xc23b22, 0, 0.16, 0);
  for (const s of [-1, 1]) {
    part(parts, new THREE.SphereGeometry(0.15, 7, 5).scale(1, 0.7, 1.4), 0xa82f18, s * 0.55, 0.1, 0.18);
    part(parts, new THREE.CylinderGeometry(0.03, 0.03, 0.18, 4), 0x8a2a14, s * 0.12, 0.32, 0.12);
    part(parts, new THREE.SphereGeometry(0.05, 6, 5), 0x1a1a1a, s * 0.12, 0.42, 0.12);
  }
  return mergeGeometries(parts, false)!;
}

export class CrabCup implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  /** Run-only dressing (mounds, banner, buckets): hidden at rest, shown while a race is live. */
  private runGroup = new THREE.Group();
  private restRing: InstHandle | null = null;
  private rings!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private ring = 0;
  private timeLeft = 0;
  private burrowed = false;
  private burrowLeft = 0;
  private hadBurrow = false;
  private gull = false;
  private gullLeft = 0;
  private gullUsed = false;
  private doublePay = false;
  private freeHop = false;
  private hopping = 0;
  private hopFrom = new THREE.Vector3();
  private hopTo = new THREE.Vector3();
  private wins = 0;
  private peds: CharacterModel[] = [];
  private crabs: THREE.Mesh[] = [];
  private gullMesh!: THREE.Mesh;
  private tmpM = new THREE.Matrix4();
  private tmpQ = new THREE.Quaternion();
  private tmpE = new THREE.Euler();
  private tmpP = new THREE.Vector3();
  private tmpS = new THREE.Vector3(1, 1, 1);

  constructor(private game: Game) {
    (game as any).crabCup = this;
    this.group.name = 'crab-cup';
    this.runGroup.name = 'crab-cup-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.buildRest();
    this.buildScenery();
    const geo = crabGeometry();
    for (let i = 0; i < 5; i++) {
      const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, flatShading: true }));
      m.name = `crab-cup-crab-${i}`; m.castShadow = false; m.visible = false;
      m.position.set(RINGS[i].x + 3, 0.05, RINGS[i].z + 2);
      this.runGroup.add(m); this.crabs.push(m);
    }
    // Seagull: white body + wings, bobbing over the current ring.
    const gparts: THREE.BufferGeometry[] = [];
    part(gparts, new THREE.SphereGeometry(0.32, 8, 6).scale(1, 0.8, 1.5), 0xf2f2f2, 0, 0, 0);
    part(gparts, new THREE.BoxGeometry(1.1, 0.06, 0.35), 0xe8e8e8, 0, 0.12, 0);
    part(gparts, new THREE.ConeGeometry(0.07, 0.3, 5).rotateX(Math.PI / 2), 0xffb03a, 0, 0.02, 0.55);
    const ggeo = mergeGeometries(gparts, false);
    if (ggeo) {
      this.gullMesh = new THREE.Mesh(ggeo, mats.std({ vertexColors: true, roughness: 0.7 }));
      this.gullMesh.name = 'crab-cup-gull'; this.gullMesh.castShadow = false; this.gullMesh.visible = false;
      this.runGroup.add(this.gullMesh);
    }
    this.rings = inst.batch('ring', 5, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2) });
    this.rings.visible = false;
    this.layoutRings(0);
    for (let i = 0; i < 5; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      try { m.applyLook(randomLook('beach', i % 2 === 1, () => 0.25 + i * 0.12)); } catch { /* default */ }
      m.object.position.set(RINGS[i].x - 2.6, 0, RINGS[i].z + 2.6);
      m.object.rotation.y = Math.PI * 0.75;
      m.object.visible = false;
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.runGroup.add(m.object);
      this.peds.push(m);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRace(false, 'You went down mid-race'); });
    try {
      this.wins = Number(JSON.parse(localStorage.getItem('havocbay-crab-cup') ?? '{}').wins) || 0;
    } catch { /* first run */ }
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'crab-cup', name: 'CRAB CUP', glyph: 'C', bg: '#c23b22',
        rows: () => [
          { t: 'Crab Cup', s: this.active ? `Ring ${this.ring + 1}/5 - ${Math.ceil(this.timeLeft)}s left` : this.lowTide() ? 'Low tide - race is on' : '06:00-10:00 low tide only', c: '#ffd23f' },
          { t: 'Start the race', s: this.active ? 'Race live' : `5 rings, finish pays ${PAY.gig} dollars`, act: () => this.startRace() },
        ],
      });
    } catch { /* phone optional */ }
  }

  /** At rest a visitor sees only this: a CRAB CUP sign, a 2.5 m ring and a small pavement. */
  private buildRest() {
    const slab = new THREE.Mesh(new THREE.BoxGeometry(5, 0.08, 5), mats.std({ color: 0xb8b0a0, roughness: 0.9 }));
    slab.position.set(CX, 0.04, CZ); slab.name = 'crab-cup-pavement'; slab.receiveShadow = true;
    this.group.add(slab);
    props.add(this.group, 'sign', { x: CX, y: 0, z: CZ + 2.5, rotY: Math.PI, text: 'CRAB CUP', color: 0xc23b22 });
    this.restRing = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 1.25, color: 0xffd23f, owner: this.group });
  }

  private buildScenery() {
    const parts: THREE.BufferGeometry[] = [];
    // Sand mounds + burrow sand piles along the course.
    for (let i = 0; i < 8; i++) {
      const x = CX - 16 + (i % 4) * 11, z = CZ - 6 - Math.floor(i / 4) * 34;
      part(parts, new THREE.SphereGeometry(1.6, 8, 5).scale(1, 0.35, 1), 0xdcc49a, x, 0.1, z);
    }
    // Start banner: two poles + sign board.
    part(parts, new THREE.CylinderGeometry(0.09, 0.09, 3.4, 6), 0x6b4423, CX - 3.4, 1.7, CZ + 3.4);
    part(parts, new THREE.CylinderGeometry(0.09, 0.09, 3.4, 6), 0x6b4423, CX + 3.4, 1.7, CZ + 3.4);
    part(parts, new THREE.BoxGeometry(7.4, 1.1, 0.1), 0xc23b22, CX, 3.05, CZ + 3.4);
    part(parts, new THREE.BoxGeometry(7.4, 0.22, 0.12), 0xffd23f, CX, 2.42, CZ + 3.4);
    // Buckets + a crate by the start.
    part(parts, new THREE.CylinderGeometry(0.32, 0.26, 0.45, 9), 0x2a6fd8, CX - 4.4, 0.23, CZ + 1.6);
    part(parts, new THREE.CylinderGeometry(0.32, 0.26, 0.45, 9), 0xd84a6a, CX + 4.4, 0.23, CZ + 1.6);
    part(parts, new THREE.BoxGeometry(1.1, 0.8, 1.1), 0x8a5a3a, CX + 4.6, 0.4, CZ + 0.4, 0.3);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.name = 'crab-cup-scenery'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.runGroup.add(mesh);
  }

  /** Low tide: 06:00-10:00 at the fallback flats, or while LowTide is exposed. */
  private lowTide(): boolean {
    const tod = this.game.gfx.timeOfDay;
    const lt = this.game.feature<{ debug?: () => { active?: boolean } }>('LowTide');
    let ltActive: boolean | undefined;
    try { ltActive = lt?.debug?.().active; } catch { ltActive = undefined; }
    return (tod >= 6 && tod < 10) || ltActive === true;
  }

  private layoutRings(current: number, pulse = 0) {
    for (let i = 0; i < 5; i++) {
      const r = RINGS[i];
      this.tmpP.set(r.x, 0.06, r.z);
      this.tmpE.set(0, 0, 0); this.tmpQ.setFromEuler(this.tmpE);
      const s = 1 + (i === current ? 0.12 * Math.sin(pulse) : 0);
      this.tmpS.set(s, s, s);
      this.tmpM.compose(this.tmpP, this.tmpQ, this.tmpS);
      this.rings.setMatrixAt(i, this.tmpM);
      this.rings.setColorAt(i, i < current ? COL_DONE : i === current ? (this.burrowed || this.gull ? COL_BAD : COL_CUR) : COL_NEXT);
    }
  }

  private startRace() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 8) { this.game.hud.toast('CRAB CUP', 'Go to the start ring first'); return; }
    if (!this.lowTide()) { this.game.hud.toast('CRAB CUP', 'Not low tide - back at 06:00'); return; }
    this.active = true; this.runGroup.visible = true; this.ring = 0; this.timeLeft = RACE_SECONDS;
    this.burrowed = false; this.gull = false; this.gullUsed = false; this.hadBurrow = false; this.doublePay = false; this.hopping = 0; this.freeHop = false;
    this.crabs.forEach((c, i) => { c.visible = i === 0; if (i === 0) c.position.set(RINGS[0].x + 3, 0.05, RINGS[0].z + 2); });
    this.peds.forEach((m) => { m.object.visible = true; });
    this.rings.visible = true;
    this.layoutRings(0);
    this.blip.x = RINGS[0].x; this.blip.z = RINGS[0].z; this.blip.color = '#ffd23f'; this.blip.size = 10;
    this.game.bus.emit('mission', { kind: 'start', id: 'crab-cup', text: 'Coax 5 crabs through the rings before the tide rises' });
    this.game.hud.toast('CRAB CUP', `5 rings in 4 minutes - each ${PAY.petty} dollars, finish ${PAY.gig} dollars`);
    this.rollTwists();
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private rollTwists() {
    // Burrow: 40% per ring, guaranteed once by the third ring.
    this.burrowed = this.ring < 4 && (this.ring === 2 && !this.hadBurrow ? true : Math.random() < 0.4);
    if (this.burrowed) { this.hadBurrow = true; this.burrowLeft = 20; }
    // Seagull: 20% per ring, steals a snack once per race.
    this.gull = !this.gullUsed && !this.burrowed && Math.random() < 0.2;
    if (this.gull) { this.gullUsed = true; this.gullLeft = 20; }
    this.doublePay = false;
    if (this.burrowed) {
      this.crabs[this.ring].position.set(RINGS[this.ring].x, -0.12, RINGS[this.ring].z);
      this.game.hud.toast('BURROWED!', 'A crab dug in - hold to work 1 s to coax it out');
    }
    if (this.gull) this.game.hud.toast('SEAGULL!', 'It stole a snack - chase it off for double pay');
    this.layoutRings(this.ring);
  }

  private coax() {
    if (!this.active || this.hopping > 0) return;
    if (this.burrowed) { this.coaxOut(); return; }
    if (this.gull) return; // chase the gull first
    const pay = this.freeHop ? 0 : this.doublePay ? PAY.petty * 2 : PAY.petty;
    this.freeHop = false;
    if (pay > 0) {
      this.game.bus.emit('cash', { amount: pay, reason: 'crab cup ring' });
      this.game.hud.toast(`CRAB ${this.ring + 1}/5`, `Coaxed to the ring - +${pay} dollars${this.doublePay ? ' (double!)' : ''}`);
    } else {
      this.game.hud.toast(`CRAB ${this.ring + 1}/5`, 'Already paid for the dig-out - hopping to the ring');
    }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.hopFrom.copy(this.crabs[this.ring].position);
    this.hopTo.set(RINGS[this.ring].x, 0.05, RINGS[this.ring].z);
    this.hopping = 1.2;
  }

  private coaxOut() {
    if (!this.active || !this.burrowed) return;
    this.burrowed = false; this.freeHop = true;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'crab cup burrow coaxed' });
    this.game.hud.toast('CRAB OUT!', `+${PAY.petty} dollars - dug out of the burrow`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.crabs[this.ring].position.set(RINGS[this.ring].x, 0.05, RINGS[this.ring].z);
    this.layoutRings(this.ring);
  }

  private chaseGull() {
    if (!this.active || !this.gull) return;
    this.gull = false; this.doublePay = true;
    this.game.hud.toast('GULL CHASED OFF!', 'Snack saved - next coax pays double');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.layoutRings(this.ring);
  }

  private advance() {
    this.ring++;
    if (this.ring >= 5) { this.finishRace(); return; }
    const r = RINGS[this.ring];
    this.crabs[this.ring - 1].visible = false;
    this.crabs[this.ring].visible = true;
    this.crabs[this.ring].position.set(r.x + 3, 0.05, r.z + 2);
    this.blip.x = r.x; this.blip.z = r.z;
    this.rollTwists();
  }

  private finishRace() {
    this.wins++;
    try { localStorage.setItem('havocbay-crab-cup', JSON.stringify({ wins: this.wins })); } catch { /* private */ }
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'crab cup finished' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'crab-cup', text: `All 5 crabs guided - +${PAY.gig} dollars` });
    this.game.hud.toast('CRAB CUP WON!', `Top shell - all 5 crabs home, +${PAY.gig} dollars`);
    this.endRace(true);
  }

  private endRace(ok = false, why = '') {
    if (!this.active && !ok) { this.setHud(''); return; }
    this.active = false; this.runGroup.visible = false; this.burrowed = false; this.gull = false; this.hopping = 0;
    this.rings.visible = false; this.gullMesh.visible = false;
    this.crabs.forEach((c) => { c.visible = false; });
    this.peds.forEach((m) => { m.object.visible = false; });
    if (!ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crab-cup', text: why });
      this.game.hud.toast('CRAB CUP OVER', why);
    }
    this.setHud('');
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    const p = this.game.player.position;
    const low = this.lowTide();
    if (!this.active) {
      if (camNear) {
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = low ? '#ffd23f' : '#8a8f96'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
      }
      if (low && !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'crab-cup-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
          label: `Start the Crab Cup - 5 rings, finish pays ${PAY.gig} dollars`,
          act: () => this.startRace(),
        });
      }
      this.setHud(camNear ? (low ? 'CRAB CUP - low tide, 5 rings, finish pays 300 dollars' : 'CRAB CUP - 06:00-10:00 low tide only') : '');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRace(false, `Out of time on ring ${this.ring + 1} of 5`); return; }
    if (!low) { this.endRace(false, 'The tide rose - race over'); return; }
    // Hop animation for the crab just coaxed to its ring.
    if (this.hopping > 0) {
      this.hopping -= dt;
      const k = 1 - Math.max(0, this.hopping) / 1.2;
      const c = this.crabs[this.ring];
      c.position.lerpVectors(this.hopFrom, this.hopTo, k);
      c.position.y = 0.05 + Math.sin(k * Math.PI) * 0.7;
      if (this.hopping <= 0) { c.position.copy(this.hopTo); c.position.y = 0.05; this.advance(); }
    }
    if (this.burrowed) {
      this.burrowLeft -= dt;
      if (this.burrowLeft <= 0) {
        this.burrowed = false;
        this.game.hud.toast('RING LOST', 'The burrower stayed buried - on to the next ring');
        this.advance();
      }
    }
    if (this.gull) {
      this.gullLeft -= dt;
      if (this.gullLeft <= 0) {
        this.gull = false;
        this.game.hud.toast('GULL WON', 'The snack is gone - no double pay on this ring');
      }
    }
    const r = RINGS[this.ring];
    this.blip.color = this.burrowed || this.gull ? '#ff5a3a' : '#ffd23f';
    this.game.frameBlips.push(this.blip);
    this.layoutRings(this.ring, this.game.time * 4);
    // Seagull circles the ring.
    if (this.gullMesh) {
      this.gullMesh.visible = this.gull;
      if (this.gull) {
        const a = this.game.time * 2.2;
        this.gullMesh.position.set(r.x + Math.cos(a) * 2.2, 2.2 + Math.sin(this.game.time * 3) * 0.3, r.z + Math.sin(a) * 2.2);
        this.gullMesh.rotation.y = -a;
      }
    }
    const dist2 = (p.x - r.x) ** 2 + (p.z - r.z) ** 2;
    if (dist2 < 20.25 && !this.game.dead && !this.game.player.vehicle) {
      if (this.burrowed) {
        (this.game as any).interact?.offer({
          id: 'crab-cup-burrow', x: r.x, y: 1, z: r.z, r: 4.5, priority: 6, hold: 1,
          label: `Coax the burrowed crab out - hold to work - ${Math.ceil(this.burrowLeft)}s left`,
          act: () => this.coaxOut(),
        });
      } else if (this.gull) {
        (this.game as any).interact?.offer({
          id: 'crab-cup-gull', x: r.x, y: 1, z: r.z, r: 4.5, priority: 6, hold: 1,
          label: `Chase off the seagull - hold to work - double pay, ${Math.ceil(this.gullLeft)}s left`,
          act: () => this.chaseGull(),
        });
      } else if (this.hopping <= 0) {
        (this.game as any).interact?.offer({
          id: 'crab-cup-coax', x: r.x, y: 1, z: r.z, r: 4.5, priority: 6, hold: 1,
          label: this.freeHop ? `Hop crab ${this.ring + 1}/5 to the ring - hold to work` : `Coax crab ${this.ring + 1}/5 to the ring - hold to work, +${this.doublePay ? PAY.petty * 2 : PAY.petty} dollars`,
          act: () => this.coax(),
        });
      }
    }
    if (Math.hypot(cam.x - CX, cam.z - CZ) < 150) {
      for (const m of this.peds) if (m.object.visible) { try { m.update(dt); } catch { /* not ready */ } }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    const state = this.burrowed ? `BURROWED - coax it out, ${Math.ceil(this.burrowLeft)}s` : this.gull ? `SEAGULL - chase it off, ${Math.ceil(this.gullLeft)}s` : this.hopping > 0 ? 'CRAB HOPPING!' : `CRAB ${this.ring + 1}/5 - coax to the ring${this.doublePay ? ' (DOUBLE PAY)' : ''}`;
    this.setHud(`${state} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - r.x, p.z - r.z))}m to the ring`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, ring: this.ring,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      burrowed: this.burrowed, gull: this.gull, lowTide: this.lowTide(),
      wins: this.wins, peds: this.peds.length, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.rings.dispose(); } catch { /* already gone */ }
    this.restRing?.remove(); this.restRing = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).crabCup;
  }
}
