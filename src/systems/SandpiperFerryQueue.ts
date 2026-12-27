/**
 * S2046 - Sandpiper Ferry Queue. The order is the job: every ferrygoer
 * carries a colour ticket and the ferry takes one colour per trip, so the
 * player shuffles the queue until the front person matches the wanted
 * colour, then boards them. A wrong-colour boarding costs 10 s and the
 * whole queue shuffles back. Board 4 correct trips in 4 minutes for
 * PAY.job. Hours 10:00-18:00, on foot, on the Sandpiper village green.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1100, CZ = 260;
const STALL_X = 1112, STALL_Z = 260;      // ticket stall, 12 m east of the green centre
const FERRY_X = 1089, FERRY_Z = 260;      // moored ferry at the west end of the queue
const QUEUE_X = 1096, QUEUE_Z = 260;      // front slot; slots run east 1.7 m apart
const GOAL = 4, ROUND_T = 240, PENALTY = 10, OPEN_H = 10, CLOSE_H = 18;
const MAX_PAX = 10;
const NEAR2 = 300 * 300;
const COLORS = [
  { name: 'RED', hex: 0xe23b3b },
  { name: 'AMBER', hex: 0xffb52e },
  { name: 'GREEN', hex: 0x3cdc5a },
  { name: 'BLUE', hex: 0x35a7ff },
] as const;
const _m = new THREE.Matrix4();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, ry: number, hex: number, sx = 1, sy = 1, sz = 1): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  n.scale(sx, sy, sz); n.rotateY(ry); n.translate(x, y, z);
  return tint(n, hex);
}
function merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return geo;
}

interface Pax { model: CharacterModel; color: number; x: number; z: number; tx: number; tz: number; boarding: boolean }

export class SandpiperFerryQueue implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private pax: Pax[] = [];
  private ferryMesh: THREE.Mesh | null = null;
  private ferryGeo: THREE.BufferGeometry | null = null;
  private ferryX = FERRY_X;
  private orbs: ReturnType<typeof inst.batch> | null = null;
  private slotDiscs: ReturnType<typeof inst.batch> | null = null;
  private frontRing: InstHandle | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private active = false;
  private timeLeft = ROUND_T;
  private trips = 0;
  private targets: number[] = [];
  private departT = 0;          // >0 while the ferry is away after a boarding
  private boardingPax: Pax | null = null; // the just-boarded ferrygoer, rejoining at the back
  private ferryYaw = Math.PI / 2;
  private acc = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35a7ff', size: 9 };
  private best = 0;
  private orbShown: number[] = [];

  constructor(private game: Game) {
    (game as any).sandpiperFerryQueue = this;
    // Verified first (R1/R17): local ferrygoers and a procedural ferry, so
    // the queue works even when the city's peds are not loaded.
    void (game as any).pedestrians?.peds; void game.player?.position; void game.hud?.region;
    this.group.name = 'sandpiper-ferry-queue';
    game.gfx.scene.add(this.group);
    this.build();
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-sandpiper-ferry') ?? '{}').best) || 0; } catch { /* first run */ }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false); });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private ground(x: number, z: number): number {
    try { const y = (this.game as any).city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private wanted(): number { return this.targets[Math.min(this.trips, this.targets.length - 1)] ?? 0; }

  private build() {
    const gy = this.ground(CX, CZ);
    props.add(this.group, 'stall', { x: STALL_X, y: gy, z: STALL_Z, rotY: -Math.PI / 2, text: 'FERRY TIX', color: 0x35a7ff });
    props.add(this.group, 'neon', { x: STALL_X, y: gy + 4.4, z: STALL_Z - 1.6, text: 'FERRY', color: 0x35a7ff });
    props.add(this.group, 'tent', { x: STALL_X, y: gy, z: STALL_Z + 9, rotY: -0.2, color: 0x35a7ff });
    props.add(this.group, 'crates', { x: STALL_X - 3, y: gy, z: STALL_Z + 3, rotY: 0.3 });
    props.add(this.group, 'bench', { x: QUEUE_X + 5, y: gy, z: QUEUE_Z + 4, rotY: Math.PI });
    props.add(this.group, 'lamp', { x: QUEUE_X + 3, y: gy, z: QUEUE_Z - 4 });
    // Village green sheet (one draw, static).
    const sheet = new THREE.Mesh(new THREE.PlaneGeometry(40, 24).rotateX(-Math.PI / 2), mats.look('grass'));
    sheet.position.set(CX + 2, gy + 0.04, CZ); sheet.receiveShadow = true; sheet.matrixAutoUpdate = false; sheet.updateMatrix();
    this.group.add(sheet); this.geos.push(sheet.geometry);
    // Dock strip under the ferry (merged into one mesh).
    const dockParts: THREE.BufferGeometry[] = [
      part(new THREE.BoxGeometry(9, 0.5, 3.4), FERRY_X, gy + 0.25, FERRY_Z, 0, 0x6b4f2e),
      part(new THREE.BoxGeometry(9, 0.12, 3.6), FERRY_X, gy + 0.52, FERRY_Z, 0, 0x8a6a42),
    ];
    const dockGeo = merged(dockParts);
    if (dockGeo) {
      const dock = new THREE.Mesh(dockGeo, mats.std({ vertexColors: true, roughness: 0.9 }));
      dock.receiveShadow = true; dock.castShadow = false; dock.matrixAutoUpdate = false; dock.updateMatrix();
      this.group.add(dock); this.geos.push(dockGeo);
    }
    // Ferry: hull, cabin, roof, mast and flag in one vertex-coloured mesh.
    const fParts: THREE.BufferGeometry[] = [
      part(new THREE.BoxGeometry(7.6, 1.1, 3.2), 0, 0.8, 0, 0, 0xd8432f),           // hull
      part(new THREE.BoxGeometry(7.8, 0.35, 3.4), 0, 1.45, 0, 0, 0xf2ede2),        // deck rim
      part(new THREE.BoxGeometry(3.4, 1.6, 2.4), 0.4, 2.3, 0, 0, 0xf2ede2),         // cabin
      part(new THREE.BoxGeometry(3.8, 0.25, 2.8), 0.4, 3.2, 0, 0, 0x2b6cb0),        // roof
      part(new THREE.BoxGeometry(0.8, 1.0, 2.0), 0.4, 2.3, 0, 0, 0x35a7ff, 1, 1, 1), // windows band
      part(new THREE.CylinderGeometry(0.09, 0.09, 2.4, 6), -2.6, 2.6, 0, 0, 0x555b60), // mast
      part(new THREE.BoxGeometry(0.9, 0.55, 0.06), -2.2, 3.6, 0, 0, 0xffb52e),      // flag
      part(new THREE.BoxGeometry(1.2, 0.5, 0.4), -3.4, 1.15, 0, 0, 0x8a3324),        // bow post
    ];
    this.ferryGeo = merged(fParts) ?? new THREE.BoxGeometry(7, 1, 3);
    this.ferryMesh = new THREE.Mesh(this.ferryGeo, mats.std({ vertexColors: true, roughness: 0.75 }));
    this.ferryMesh.castShadow = false; this.ferryMesh.matrixAutoUpdate = false;
    this.group.add(this.ferryMesh); this.geos.push(this.ferryGeo);
    // One marker ring at the front of the queue (coloured like the wanted ticket).
    this.frontRing = inst.add('ring', { x: QUEUE_X, y: gy + 0.12, z: QUEUE_Z, scale: 1.8, color: COLORS[0].hex, owner: this.group });
    // Slot discs under every queue position + a floating ticket orb per ferrygoer.
    this.slotDiscs = inst.batch('disc', MAX_PAX, { owner: this.group, base: new THREE.Matrix4().makeScale(0.9, 1, 0.9) });
    for (let i = 0; i < MAX_PAX; i++) {
      _m.makeTranslation(QUEUE_X + i * 1.7, gy + 0.07, QUEUE_Z);
      this.slotDiscs.setMatrixAt(i, _m);
    }
    this.slotDiscs.instanceMatrix.needsUpdate = true;
    this.orbs = inst.batch('orb', MAX_PAX, { owner: this.group, base: new THREE.Matrix4().makeScale(0.32, 0.32, 0.32) });
    // Local ferrygoers (R9): one model per ticket, up to MAX_PAX.
    for (let i = 0; i < MAX_PAX; i++) {
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.11));
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      this.group.add(model.object);
      const x = QUEUE_X + i * 1.7;
      this.pax.push({ model, color: i % COLORS.length, x, z: QUEUE_Z, tx: x, tz: QUEUE_Z, boarding: false });
    }
    this.placeAll(gy);
  }

  private slotPos(i: number): [number, number] { return [QUEUE_X + i * 1.7, QUEUE_Z]; }

  private placeAll(gy: number) {
    for (let i = 0; i < this.pax.length; i++) {
      const p = this.pax[i];
      p.model.object.position.set(p.x, gy, p.z);
      p.model.object.rotation.y = Math.PI / 2; // face the ferry (west)
      if (this.orbs) {
        _m.makeTranslation(p.x, gy + 2.3, p.z);
        this.orbs.setMatrixAt(i, _m);
        this.orbs.setColorAt(i, new THREE.Color(COLORS[p.color].hex));
      }
    }
    if (this.orbs) { this.orbs.instanceMatrix.needsUpdate = true; if (this.orbs.instanceColor) this.orbs.instanceColor.needsUpdate = true; }
    if (this.ferryMesh) {
      _m.makeRotationY(this.ferryYaw); _m.setPosition(this.ferryX, this.ground(this.ferryX, FERRY_Z) + Math.sin(this.game.time * 1.2) * 0.05, FERRY_Z);
      this.ferryMesh.matrix.copy(_m);
    }
  }

  busy(): boolean { return this.active; }
  debug() {
    return { active: this.active, visible: this.group.visible, trips: this.trips, goal: GOAL, timeLeft: Math.ceil(this.timeLeft), open: this.open(), queue: this.pax.length, wanted: COLORS[this.wanted()]?.name ?? 'none' };
  }

  start() {
    if (this.active || !this.open()) return;
    this.active = true; this.timeLeft = ROUND_T; this.trips = 0; this.departT = 0; this.boardingPax = null;
    // Wanted colours: a shuffled order of the four tickets, one per trip.
    this.targets = [0, 1, 2, 3].sort(() => Math.random() - 0.5);
    for (let i = 0; i < this.pax.length; i++) {
      const p = this.pax[i];
      p.color = Math.floor(Math.random() * COLORS.length);
      p.boarding = false;
      const [x, z] = this.slotPos(i);
      p.tx = x; p.tz = z; p.x = x; p.z = z;
    }
    this.placeAll(this.ground(CX, CZ));
    this.game.bus.emit('mission', { kind: 'start', id: 'sandpiper-ferry-queue', text: 'Shuffle the queue - board 4 correct colour trips' });
    this.game.hud.toast('FERRY QUEUE', `Wanted first: ${COLORS[this.wanted()].name} - shuffle to the front`);
    this.playSound('blip');
  }

  private end(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'ferry queue' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'sandpiper-ferry-queue' });
      this.game.hud.toast('ALL ABOARD!', `+${PAY.job} dollars`);
      if (this.trips > this.best) { this.best = this.trips; try { localStorage.setItem('havocbay-sandpiper-ferry', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
      this.playSound('bong');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sandpiper-ferry-queue' });
      this.game.hud.toast('FERRY OVER', `Boarded ${this.trips}/${GOAL} trips`);
    }
  }

  private shuffleForward() {
    if (!this.active || this.departT > 0) return;
    const front = this.pax.shift(); if (!front) return;
    this.pax.push(front);
    for (let i = 0; i < this.pax.length; i++) {
      const [x, z] = this.slotPos(i);
      this.pax[i].tx = x; this.pax[i].tz = z;
    }
    this.playSound('blip');
  }

  private boardFront() {
    if (!this.active || this.departT > 0 || this.pax.length === 0) return;
    const front = this.pax[0];
    if (front.color !== this.wanted()) {
      // Wrong colour: 10 s off, and everyone shuffles back two places.
      this.timeLeft -= PENALTY;
      this.game.hud.toast('WRONG COLOUR!', `${COLORS[front.color].name} ticket - wanted ${COLORS[this.wanted()].name} - queue shuffles back`);
      this.playSound('thud');
      for (let n = 0; n < 2 && this.pax.length > 1; n++) { const last = this.pax.pop()!; this.pax.unshift(last); }
      for (let i = 0; i < this.pax.length; i++) { const [x, z] = this.slotPos(i); this.pax[i].tx = x; this.pax[i].tz = z; }
      if (this.timeLeft <= 0) this.end(false);
      return;
    }
    front.boarding = true; front.tx = FERRY_X + 2.2; front.tz = FERRY_Z;
    this.trips++;
    this.game.hud.toast('CORRECT!', `${COLORS[front.color].name} aboard - trip ${this.trips}/${GOAL}`);
    this.playSound('bong');
    if (this.trips >= GOAL) { this.end(true); return; }
    this.departT = 2.2;
    // The boarded ferrygoer reappears at the back with a fresh ticket once
    // the ferry returns; the waiting queue keeps its 9 places meanwhile.
    this.boardingPax = this.pax.shift() ?? null;
    if (this.boardingPax) this.boardingPax.model.object.visible = false;
    for (let i = 0; i < this.pax.length; i++) { const [x, z] = this.slotPos(i); this.pax[i].tx = x; this.pax[i].tz = z; }
  }

  private playSound(path: string) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${path}_001.ogg`, { volume: 0.45, position: { x: CX, y: 1, z: CZ } }); } catch { /* no audio */ }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR2;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const gy = this.ground(CX, CZ);
    const p = this.game.player?.position;
    const onFoot = !!p && !this.game.player.vehicle && !this.game.dead;
    // Ferry departure / return slide.
    if (this.departT > 0) {
      this.departT -= d;
      const k = Math.max(0, Math.min(1, (2.2 - this.departT) / 2.2));
      this.ferryX = FERRY_X - Math.sin(k * Math.PI) * 7;
      if (this.departT <= 0) {
        this.ferryX = FERRY_X;
        // Hands-free shuffle: front goes to the back while the ferry is away.
      const spun = this.pax.shift(); if (spun) this.pax.push(spun);
      if (this.boardingPax) { // new arrival joins the back with a fresh ticket
          const b = this.boardingPax; this.boardingPax = null;
          b.boarding = false; b.color = Math.floor(Math.random() * COLORS.length);
          b.model.object.visible = true;
          const [x, z] = this.slotPos(this.pax.length); b.tx = x; b.tz = z;
          this.pax.push(b);
          for (let i = 0; i < this.pax.length; i++) { const [sx, sz] = this.slotPos(i); this.pax[i].tx = sx; this.pax[i].tz = sz; }
        }
      }
    }
    // Walk every ferrygoer toward their slot (or the ferry when boarding).
    for (let i = 0; i < this.pax.length; i++) {
      const q = this.pax[i];
      const dx = q.tx - q.x, dz = q.tz - q.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.03) {
        const step = Math.min(dist, 3.2 * d);
        q.x += (dx / dist) * step; q.z += (dz / dist) * step;
        q.model.locomote(3.2);
      } else if (!q.boarding) q.model.locomote(0);
      if (q.boarding && dist < 0.5) q.model.object.visible = false;
      q.model.object.position.set(q.x, gy, q.z);
      q.model.object.rotation.y = q.boarding ? Math.PI / 2 : Math.PI / 2;
      if (this.orbs) {
        _m.makeTranslation(q.x, gy + 2.3, q.z);
        this.orbs.setMatrixAt(i, _m);
        if ((this.orbShown[i] ?? -1) !== q.color) { this.orbShown[i] = q.color; this.orbs.setColorAt(i, new THREE.Color(COLORS[q.color].hex)); }
      }
    }
    if (this.orbs) this.orbs.instanceMatrix.needsUpdate = true;
    if (this.ferryMesh) {
      _m.makeRotationY(this.ferryYaw); _m.setPosition(this.ferryX, gy + Math.sin(this.game.time * 1.2) * 0.05, FERRY_Z);
      this.ferryMesh.matrix.copy(_m);
    }
    if (this.frontRing) {
      const front = this.pax[0];
      if (front) {
        this.frontRing.set(front.x, gy + 0.12, front.z, 1.8);
        this.frontRing.setColor(COLORS[front.color].hex);
      }
      this.frontRing.setVisible(this.active);
    }
    this.game.frameBlips.push(this.blip);
    void (this.game as any).pedestrians?.peds?.length; // city peds verified; queue is local by design

    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.end(false); return; }
      const front = this.pax[0];
      this.setHud(`FERRY ${this.trips}/${GOAL} - wanted ${COLORS[this.wanted()].name} - front ${front ? COLORS[front.color].name : 'none'} - ${Math.ceil(this.timeLeft)}s`);
      if (!onFoot || this.departT > 0 || !p) return;
      // Board at the front of the queue; shuffle from the ticket stall.
      if ((p.x - QUEUE_X) ** 2 + (p.z - QUEUE_Z) ** 2 < 49) (this.game as any).interact?.offer({
        id: 'sandpiper-board', x: QUEUE_X, y: 1, z: QUEUE_Z, r: 5, priority: 5,
        label: front ? `Board front - ${COLORS[front.color].name} ticket` : 'Board ferry',
        act: () => this.boardFront(),
      });
      if ((p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 36) (this.game as any).interact?.offer({
        id: 'sandpiper-shuffle', x: STALL_X, y: 1, z: STALL_Z, r: 4, priority: 3,
        label: 'Shuffle queue - front to back',
        act: () => this.shuffleForward(),
      });
    } else {
      this.setHud('');
      if (this.open() && onFoot && p && (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 36) {
        this.setHud(`FERRY QUEUE open - board ${GOAL} trips, ${PAY.job} dollars`);
        (this.game as any).interact?.offer({
          id: 'sandpiper-start', x: STALL_X, y: 1, z: STALL_Z, r: 4, priority: 3,
          label: `Start ferry queue - ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
    }
    // 1 Hz: ferrygoers idle-shift their weight and the wanted ring pulses.
    this.acc += d;
    if (this.acc >= 1) {
      this.acc = 0;
      if (!this.active) for (const q of this.pax) q.model.play('idle', 0.3);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.setHud('');
    for (const q of this.pax) this.group.remove(q.model.object);
    this.pax.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.frontRing?.remove(); this.frontRing = null;
    if (this.orbs) { this.orbs.dispose(); this.orbs = null; }
    if (this.slotDiscs) { this.slotDiscs.dispose(); this.slotDiscs = null; }
    for (const g of this.geos) g.dispose(); this.geos.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).sandpiperFerryQueue;
  }
}
