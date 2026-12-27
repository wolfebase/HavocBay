/**
 * S1325 - Runway Slot Race: thread the slots, beat the jets.
 * At the taxiway apron by Havoc Bay International (fallback 770, 170, hours
 * 08:00-19:00, on foot) an interact.offer starts a 4-minute race: walk 4
 * blipped runway slots in order and hold to work 1.5 s at each to marshall a
 * plane into its slot (PAY.petty each, double if the slot is done in under
 * 40 s). A jet crosses the runway every 25 s - marshalling mid-crossing
 * costs 10 s - and a rival marshall ped works the same slots: being
 * overtaken costs 10 s. Finishing all 4 pays PAY.big (PAY.gig if the rival
 * finished first).
 * Planes.debugPlace() was verified: it commandeers the player into the
 * cockpit, so it cannot marshall planes on foot. This uses one local
 * scripted plane mesh on the taxiway instead (Planes presence is probed
 * with ?. and reported in debug()). Perf: one plane mesh, one jet mesh,
 * at most 4 slot rings, one rival ped, one blip, 1 Hz jet scheduling.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 770, CZ = 170;
const NEAR = 320;
const SLOTS = 4, RACE_S = 240, HOLD_S = 1.5, FAST_S = 40;
const JET_EVERY = 25, JET_DUR = 5, PENALTY_S = 10;
const SLOT_X = 770;
const SLOT_Z = [95, 135, 175, 215];
const RUNWAY_X = 700;

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}
function mergedMesh(parts: THREE.BufferGeometry[], name: string): THREE.Mesh | null {
  const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
  parts.forEach((g) => g.dispose());
  if (!merged) return null;
  const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.25 }));
  mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  return mesh;
}

export class RunwaySlotRace implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private rings: InstHandle[] = [];
  private startRing!: InstHandle;
  private plane!: THREE.Group;
  private jet!: THREE.Group;
  private rival: CharacterModel | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private left = 0;
  private slotAge = 0;
  private wins = 0;
  private jetTimer = JET_EVERY;
  private jetActive = false;
  private jetT = 0;
  private jetZ = CZ;
  private jetDir = 1;
  private acc = 0;
  private rivalIdx = 0;
  private rivalX = CX + 8;
  private rivalZ = CZ + 55;
  private rivalDwell = 0;
  private lastRivalPenalty = -1;
  private planeX = SLOT_X;
  private planeZ = SLOT_Z[0];
  private planeFromX = SLOT_X;
  private planeFromZ = SLOT_Z[0];
  private planeToX = SLOT_X;
  private planeToZ = SLOT_Z[0];
  private planeT = 1;

  constructor(private game: Game) {
    (game as any).runwaySlotRace = this;
    this.group.name = 'runway-slot-race';
    this.buildApron();
    this.buildPlane();
    this.buildJet();
    for (let i = 0; i < SLOTS; i++) {
      this.rings.push(inst.add('ring', { x: SLOT_X, y: 0.06, z: SLOT_Z[i], scale: 5, color: 0x5a6a7a, owner: this.group, visible: false }));
    }
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xffd23f, owner: this.group });
    try {
      this.rival = new CharacterModel(MODELS.woman);
      this.rival.applyLook(randomLook('worker', true));
      this.rival.object.position.set(this.rivalX, 0, this.rivalZ);
      this.rival.object.rotation.y = Math.PI;
      this.rival.whenReady.then(() => this.rival?.play('idle', 0)).catch(() => {});
      this.group.add(this.rival.object);
    } catch { this.rival = null; }
    this.game.gfx.scene.add(this.group);
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down on the taxiway'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'runway-slots', name: 'RUNWAY SLOTS', glyph: 'R', bg: '#2255aa',
        rows: () => [
          { t: 'Runway Slot Race', s: this.active ? `Slot ${this.idx + 1}/${SLOTS} - ${Math.ceil(this.left)}s left` : `08:00-19:00 at ${CX}, ${CZ} - 4 slots, finish pays ${PAY.big} dollars`, c: '#ffd23f' },
          { t: 'Start the race', s: this.active ? 'Race live' : `4 slots, each ${PAY.petty} dollars, finish ${PAY.big} dollars`, act: () => this.startRace() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    const planesApi = (this.game as any).planes ?? this.game.feature('Planes');
    return {
      active: this.active, visible: this.group.visible, slot: this.idx, slots: SLOTS,
      timeLeft: Math.max(0, Math.ceil(this.left)), rivalSlot: this.rivalIdx,
      jetActive: this.jetActive, wins: this.wins, planesApi: !!planesApi,
      planesHasDebugPlace: !!(planesApi && typeof planesApi.debugPlace === 'function'),
      x: CX, z: CZ,
    };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 19; }

  private buildApron() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number) => { geo.translate(x, y, z); parts.push(geo); };
    add(coloured(new THREE.BoxGeometry(14, 0.12, 190), 0x3a4048), SLOT_X, 0.06, CZ);
    add(coloured(new THREE.BoxGeometry(1.2, 0.14, 190), 0xffd23f), SLOT_X, 0.1, CZ);
    for (let i = 0; i < SLOTS; i++) add(coloured(new THREE.BoxGeometry(9, 0.14, 1.1), 0x59d8ff), SLOT_X, 0.1, SLOT_Z[i]);
    add(coloured(new THREE.BoxGeometry(5, 2.6, 3), 0x8a5a3a), CX - 10, 1.3, CZ - 6);
    add(coloured(new THREE.BoxGeometry(5.6, 0.18, 3.6), 0x4e3018), CX - 10, 2.7, CZ - 6);
    add(coloured(new THREE.CylinderGeometry(0.08, 0.08, 5, 6), 0x39434e), CX + 8, 2.5, CZ + 8);
    add(coloured(new THREE.BoxGeometry(2.6, 0.5, 0.12), 0xffd23f), CX + 8, 5.1, CZ + 8);
    const mesh = mergedMesh(parts, 'slot-apron');
    if (mesh) this.group.add(mesh);
  }

  private buildPlane() {
    this.plane = new THREE.Group();
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number) => { geo.translate(x, y, z); parts.push(geo); };
    add(coloured(new THREE.BoxGeometry(2.4, 2.2, 12), 0xd8dee6), 0, 1.8, 0);
    add(coloured(new THREE.BoxGeometry(2.6, 1.4, 3), 0x2a6fa8), 0, 1.9, 5.2);
    add(coloured(new THREE.BoxGeometry(14, 0.5, 3.2), 0xd8dee6), 0, 2.2, -0.5);
    add(coloured(new THREE.BoxGeometry(0.5, 3, 2.8), 0xd8dee6), 0, 3.2, -5.2);
    add(coloured(new THREE.CylinderGeometry(0.7, 0.7, 3, 8), 0x8a939e), -3.4, 2.2, 0.4);
    add(coloured(new THREE.CylinderGeometry(0.7, 0.7, 3, 8), 0x8a939e), 3.4, 2.2, 0.4);
    add(coloured(new THREE.BoxGeometry(0.5, 1.4, 0.5), 0x222222), -1, 0.7, 4);
    add(coloured(new THREE.BoxGeometry(0.5, 1.4, 0.5), 0x222222), 1, 0.7, 4);
    add(coloured(new THREE.BoxGeometry(0.5, 1.4, 0.5), 0x222222), 0, 0.7, -4.5);
    const mesh = mergedMesh(parts, 'slot-plane');
    if (mesh) this.plane.add(mesh);
    this.plane.position.set(this.planeX, 0, this.planeZ);
    this.plane.rotation.y = Math.PI / 2;
    this.plane.visible = false;
    this.group.add(this.plane);
  }

  private buildJet() {
    this.jet = new THREE.Group();
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number) => { geo.translate(x, y, z); parts.push(geo); };
    add(coloured(new THREE.BoxGeometry(1.8, 1.8, 16), 0xe8ecf2), 0, 0, 0);
    add(coloured(new THREE.BoxGeometry(11, 0.4, 2.6), 0xe8ecf2), 0, 0.2, -1);
    add(coloured(new THREE.BoxGeometry(0.4, 2.6, 2.4), 0xc0392b), 0, 1.2, -7);
    add(coloured(new THREE.BoxGeometry(2.2, 1, 2), 0x39434e), 0, 0.4, 7.4);
    const mesh = mergedMesh(parts, 'slot-jet');
    if (mesh) this.jet.add(mesh);
    this.jet.position.set(RUNWAY_X - 120, 20, CZ);
    this.jet.rotation.y = Math.PI / 2;
    this.jet.visible = false;
    this.group.add(this.jet);
  }

  private startRace() {
    const g = this.game, p = g.player;
    if (this.active || this.disposed || g.dead || p.vehicle || (g as any).flying) return;
    if (!this.open()) { g.hud.toast('RUNWAY SLOTS CLOSED', 'The marshalls work 08:00-19:00'); return; }
    if (Math.hypot(p.position.x - CX, p.position.z - CZ) > 10) { g.hud.toast('RUNWAY SLOTS', 'Go to the marshall hut at the taxiway first'); return; }
    this.active = true; this.idx = 0; this.left = RACE_S; this.slotAge = 0;
    this.jetTimer = JET_EVERY; this.jetActive = false;
    this.rivalIdx = 0; this.rivalX = CX + 8; this.rivalZ = SLOT_Z[0] + 6; this.rivalDwell = 0; this.lastRivalPenalty = -1;
    this.planeFromX = this.planeToX = SLOT_X; this.planeFromZ = this.planeToZ = SLOT_Z[0]; this.planeT = 1;
    this.planeX = SLOT_X; this.planeZ = SLOT_Z[0];
    g.bus.emit('mission', { kind: 'start', id: 'runway-slot-race', text: 'Marshall 4 planes - hold 1.5 s at each slot' });
    g.hud.toast('SLOT RACE OUT', `4 slots, each ${PAY.petty} dollars, finish pays ${PAY.big} dollars - beat the rival marshall`);
    try { (g as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private completeSlot() {
    const g = this.game;
    if (!this.active) return;
    const fast = this.slotAge < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    g.bus.emit('cash', { amount: pay, reason: 'plane marshalled into slot' });
    if (this.jetActive) {
      this.left -= PENALTY_S;
      g.hud.toast('JET CROSSING!', `Marshalled mid-crossing - ${PENALTY_S} s off the clock`);
    } else {
      g.hud.toast(`SLOT ${this.idx + 1}/${SLOTS} MARSHALLED`, `+${pay} dollars${fast ? ' - under 40 s, double!' : ''}`);
    }
    try { (g as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= SLOTS - 1) { this.end(true, `All ${SLOTS} planes marshalled`); return; }
    this.idx++; this.slotAge = 0;
    this.planeFromX = this.planeX; this.planeFromZ = this.planeZ;
    this.planeToX = SLOT_X; this.planeToZ = SLOT_Z[this.idx]; this.planeT = 0;
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.jetActive = false; this.jet.visible = false;
    for (const h of this.rings) h.setVisible(false);
    this.plane.visible = false;
    if (won) {
      this.wins++;
      const beatRival = this.rivalIdx < SLOTS;
      const pay = beatRival ? PAY.big : PAY.gig;
      this.game.bus.emit('cash', { amount: pay, reason: 'runway slot race complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'runway-slot-race', text: `${why} - ${beatRival ? 'rival beaten' : 'rival got there first'}` });
      this.game.hud.toast('SLOT RACE BANKED!', `${why} +${pay} dollars${beatRival ? ' - you beat the rival marshall!' : ' (rival finished first)'}`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'runway-slot-race', text: `${why} - slot ${Math.min(this.idx + 1, SLOTS)}/${SLOTS}` });
      this.game.hud.toast('SLOT RACE OVER', why);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private tickSecond() {
    if (!this.active) return;
    if (!this.jetActive) {
      this.jetTimer -= 1;
      if (this.jetTimer <= 0) {
        this.jetActive = true; this.jetT = 0;
        this.jetZ = this.idx < SLOTS ? SLOT_Z[this.idx] : CZ;
        this.jetDir = Math.random() < 0.5 ? 1 : -1;
        this.jet.visible = true;
        this.game.hud.toast('JET CROSSING!', 'A jet is crossing the runway - marshalls wait');
      }
    } else if (this.jetT >= JET_DUR) {
      this.jetActive = false; this.jetTimer = JET_EVERY; this.jet.visible = false;
    }
  }

  private updateRival(dt: number) {
    if (!this.active || !this.rival) return;
    const m = this.rival.object;
    if (this.rivalIdx >= SLOTS) { m.visible = false; return; }
    m.visible = true;
    const tx = SLOT_X + 7, tz = SLOT_Z[this.rivalIdx];
    const dx = tx - this.rivalX, dz = tz - this.rivalZ;
    const d = Math.hypot(dx, dz);
    if (d < 1.2) {
      this.rivalDwell += dt;
      m.rotation.y = Math.atan2(dx, dz);
      if (this.rivalDwell > 2.5) {
        this.rivalDwell = 0; this.rivalIdx++;
        if (this.rivalIdx > this.idx && this.rivalIdx !== this.lastRivalPenalty) {
          this.lastRivalPenalty = this.rivalIdx;
          this.left -= PENALTY_S;
          this.game.hud.toast('OVERTAKEN!', `Rival marshall is on slot ${this.rivalIdx}/${SLOTS} - ${PENALTY_S} s off the clock`);
        }
      }
      try { this.rival.play('idle', 0.1); } catch { /* optional */ }
      return;
    }
    const step = Math.min(d, 5.5 * dt);
    this.rivalX += (dx / d) * step; this.rivalZ += (dz / d) * step;
    m.position.set(this.rivalX, 0, this.rivalZ);
    m.rotation.y = Math.atan2(dx, dz);
    try { this.rival.play('walk', 0.1); } catch { /* optional */ }
    if (this.rival.ready) { try { this.rival.update(dt); } catch { /* optional */ } }
  }

  update(dt: number) {
    if (this.disposed) return;
    const g = this.game, p = g.player, cam = g.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    this.startRing.setVisible(!this.active && camNear);
    if (!this.active) {
      this.plane.visible = false;
      if (!camNear) { this.setHud(''); return; }
      if (this.rival?.ready) { try { this.rival.update(dt); } catch { /* optional */ } }
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.open() ? '#ffd23f' : '#ff8a5a'; this.blip.size = 8;
      g.frameBlips.push(this.blip);
      if (!g.dead && !p.vehicle && !(g as any).flying && this.open() && Math.hypot(p.position.x - CX, p.position.z - CZ) < 7) {
        (g as any).interact?.offer({
          id: 'runway-slot-start', x: CX, y: 1.2, z: CZ, r: 7, priority: 4,
          label: `Start a slot race - 4 slots, finish pays ${PAY.big} dollars`,
          act: () => this.startRace(),
        });
      }
      this.setHud(this.open()
        ? `RUNWAY SLOT RACE - 4 slots, each ${PAY.petty} dollars, finish ${PAY.big} dollars - on foot only`
        : 'RUNWAY SLOT RACE - closed, marshalls work 08:00-19:00');
      return;
    }
    this.left -= dt;
    if (this.left <= 0) { this.end(false, `Out of time on slot ${this.idx + 1} of ${SLOTS}`); return; }
    this.slotAge += dt;
    this.acc += dt;
    if (this.acc >= 1) { this.acc -= 1; this.tickSecond(); }
    // jet crossing flight
    if (this.jetActive) {
      this.jetT += dt;
      const f = Math.min(1, this.jetT / JET_DUR);
      this.jet.position.set(this.jetDir > 0 ? RUNWAY_X - 130 + f * 260 : RUNWAY_X + 130 - f * 260, 20, this.jetZ);
      this.jet.rotation.y = this.jetDir > 0 ? Math.PI / 2 : -Math.PI / 2;
      if (this.jetT >= JET_DUR) { this.jetActive = false; this.jetTimer = JET_EVERY; this.jet.visible = false; }
    }
    // plane taxis to the next slot after each marshall
    if (this.planeT < 1) {
      this.planeT = Math.min(1, this.planeT + dt / 3);
      this.planeX = this.planeFromX + (this.planeToX - this.planeFromX) * this.planeT;
      this.planeZ = this.planeFromZ + (this.planeToZ - this.planeFromZ) * this.planeT;
    }
    this.plane.position.set(this.planeX, 0, this.planeZ);
    this.plane.visible = true;
    this.updateRival(dt);
    // slot rings + blip
    for (let i = 0; i < SLOTS; i++) {
      this.rings[i].set(SLOT_X, 0.06, SLOT_Z[i], i === this.idx ? 5.4 + Math.sin(g.time * 4) * 0.5 : 5);
      this.rings[i].setColor(i < this.idx ? 0x3cdc5a : i === this.idx ? (this.jetActive ? 0xff5a3a : 0xffd23f) : 0x5a6a7a);
      this.rings[i].setVisible(true);
    }
    const sx = SLOT_X, sz = SLOT_Z[this.idx];
    this.blip.x = sx; this.blip.z = sz; this.blip.color = this.jetActive ? '#ff5a3a' : '#ffd23f'; this.blip.size = 10;
    g.frameBlips.push(this.blip);
    if (!g.dead && !p.vehicle && !(g as any).flying) {
      (g as any).interact?.offer({
        id: 'runway-slot-marshall', x: sx, y: 1.2, z: sz, r: 5, priority: 6, hold: HOLD_S,
        label: `Marshall slot ${this.idx + 1}/${SLOTS} - hold to work - +${this.slotAge < FAST_S ? PAY.petty * 2 : PAY.petty} dollars${this.jetActive ? ' (jet crossing: -10 s!)' : ''}`,
        act: () => this.completeSlot(),
      });
    }
    this.setHud(`SLOT ${this.idx + 1}/${SLOTS} - ${Math.round(Math.hypot(p.position.x - sx, p.position.z - sz))}m - RIVAL SLOT ${Math.min(this.rivalIdx + 1, SLOTS)}/${SLOTS} - ${this.jetActive ? 'JET CROSSING! ' : ''}${Math.ceil(this.left)}s LEFT`);
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.jetActive = false;
    for (const h of this.rings) { try { h.remove(); } catch { /* already gone */ } }
    try { this.startRing.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).runwaySlotRace;
  }
}
