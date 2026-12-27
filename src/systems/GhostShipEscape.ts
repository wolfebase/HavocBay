/**
 * S942 [wild] - Ghost Ship Escape: board, loot, sink it.
 * Off the south shore at (41,451), 21:00-02:00, an interact.offer boards a
 * merged ghost ship (Boats.enter is private - no public boarding API, so the
 * merged-ship fallback is used; game.feature('Boats') is only consulted to
 * let a player already in a boat board). Loot 3 blipped cargo holds in
 * order, hold to work 1.5 s at each (+PAY.petty). A storm swell (30% per
 * hold) costs 10 s and a ghost ped shoves you once per hold. Finish for
 * PAY.big as the ship sinks. Perf: one merged ship, one ghost ped, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 41, CZ = 451;
const NEAR = 400;
const RUN_S = 240, HOLD_S = 1.5, COUNT = 3, SWELL_CHANCE = 0.3, SWELL_COST = 10;
const DECK_Y = 1.5;
const HOLDS: { name: string; x: number; z: number }[] = [
  { name: 'BOW HOLD', x: CX - 3, z: CZ - 8 },
  { name: 'MID HOLD', x: CX + 3, z: CZ },
  { name: 'STERN HOLD', x: CX - 3, z: CZ + 8 },
];
const KEY = 'havocbay-ghost-ship-escape';

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}

export class GhostShipEscape implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private ship = new THREE.Group();
  private deckBarrels: InstHandle[] = [];
  private deckBarrelXZ: [number, number][] = [];
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#7dff9a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private state: 'idle' | 'active' | 'sinking' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private sinkT = 0;
  private wins = 0;
  private ghost: CharacterModel | null = null;
  private ghostOn = false;
  private ghostShoved = false;
  private ghostPos = new THREE.Vector3();
  private swellWarned = false;
  private lanternMat = mats.unique({ color: 0x221a08, emissive: 0xffc94a, emissiveIntensity: 1.4, roughness: 0.4 });

  constructor(private game: Game) {
    (game as any).ghostShipEscape = this;
    this.group.name = 'ghost-ship-escape';
    this.ship.name = 'ghost-ship';
    this.group.add(this.ship);
    game.gfx.scene.add(this.group);
    this.load();
    this.buildShip();
    this.ring = inst.add('ring', { x: CX, y: 0.1, z: CZ, scale: 2.4, color: 0x7dff9a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#c8ffe0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down in the dark'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'ghost-ship', name: 'GHOST SHIP', glyph: 'G', bg: '#12382a',
        rows: () => [
          { t: 'Ghost Ship Escape', s: this.state === 'active' ? `Hold ${this.idx + 1}/${COUNT} - ${Math.ceil(this.timeLeft)}s left` : '21:00-02:00, 3 holds, finish pays big', c: '#7dff9a' },
          { t: 'Board the ghost ship', s: this.state === 'active' ? 'Escape live' : `Finish pays ${PAY.big} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildShip() {
    const parts: THREE.BufferGeometry[] = [];
    // hull, deck, bow/stern, cabins, masts, rigging posts, hold crates
    part(parts, new THREE.BoxGeometry(10, 2.2, 30), 0x3a2a20, CX, 0.4, CZ);
    part(parts, new THREE.BoxGeometry(10.4, 0.35, 30.4), 0x5a4632, CX, 1.6, CZ);
    part(parts, new THREE.BoxGeometry(6, 1.8, 3), 0x4a3428, CX, 0.9, CZ - 15.5); // bow taper block
    part(parts, new THREE.BoxGeometry(8, 1.6, 2.6), 0x4a3428, CX, 0.9, CZ + 15.5); // stern block
    part(parts, new THREE.BoxGeometry(4.5, 2.6, 4), 0x2c3a44, CX + 2, 3.1, CZ + 3); // cabin
    part(parts, new THREE.BoxGeometry(5, 0.4, 4.6), 0x6a5238, CX + 2, 4.5, CZ + 3); // cabin roof
    part(parts, new THREE.BoxGeometry(3.4, 1.6, 3), 0x24404a, CX - 3.5, 2.5, CZ - 2); // wheelhouse
    part(parts, new THREE.CylinderGeometry(0.22, 0.28, 13, 6), 0x2a1e14, CX, 8.2, CZ - 6); // fore mast
    part(parts, new THREE.CylinderGeometry(0.22, 0.28, 11, 6), 0x2a1e14, CX, 7.2, CZ + 6); // aft mast
    part(parts, new THREE.BoxGeometry(0.8, 0.8, 0.8), 0xffc94a, CX, 14.8, CZ - 6); // crow's nest light block
    part(parts, new THREE.BoxGeometry(0.8, 0.8, 0.8), 0xffc94a, CX, 12.8, CZ + 6);
    part(parts, new THREE.BoxGeometry(0.4, 2.4, 0.4), 0x1e2a2e, CX + 5.2, 2.7, CZ - 11); // bollards / posts
    part(parts, new THREE.BoxGeometry(0.4, 2.4, 0.4), 0x1e2a2e, CX - 5.2, 2.7, CZ + 11);
    for (let i = 0; i < COUNT; i++) { // hold crates stacked at each hold
      const h = HOLDS[i];
      part(parts, new THREE.BoxGeometry(2.2, 1.2, 2.2), 0x7a5a30, h.x, 2.4, h.z);
      part(parts, new THREE.BoxGeometry(1.6, 1.0, 1.6), 0x8a6a3a, h.x + 0.4, 3.5, h.z - 0.3);
      part(parts, new THREE.BoxGeometry(1.2, 0.7, 1.2), 0x9a7a42, h.x - 0.3, 3.9, h.z + 0.4);
    }
    // deck barrels: real prop barrels below, on the deck top (1.775)
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 }));
      mesh.castShadow = false; mesh.receiveShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.ship.add(mesh);
    }
    for (const [bx, bz] of [[CX - 4.5, CZ - 12], [CX + 4.5, CZ + 12]] as const) {
      this.deckBarrels.push(inst.add(prop('barrel'), { x: bx, y: 1.775, z: bz, color: 0x223038, owner: this.ship }));
      this.deckBarrelXZ.push([bx, bz]);
    }
    const lantern = new THREE.Mesh(new THREE.SphereGeometry(0.45, 10, 8), this.lanternMat);
    lantern.position.set(CX, 14.6, CZ - 6); lantern.castShadow = false;
    this.ship.add(lantern);
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 21 || h < 2; }
  private boatsBusy(): boolean {
    try { return !!(this.game.feature<BoatsLike>('Boats')?.active ?? (this.game as any).boats?.active); } catch { return false; }
  }
  private addHeat(h: number) { try { this.game.wanted?.addHeat(h); } catch { /* wanted optional */ } }
  private placePlayer(x: number, z: number, y: number) {
    const p = this.game.player;
    p.position.set(x, y, z);
    try { (p as any).body?.setTranslation({ x, y: y + 0.9, z }, true); } catch { /* body optional */ }
    p.velocity?.set(0, 0, 0);
  }
  private ensureGhost() {
    if (this.ghost) return;
    try {
      const m = new CharacterModel(MODELS.woman);
      m.applyLook(randomLook('gang', true, () => 0.31));
      m.object.visible = false;
      m.whenReady.then(() => { try { m.play('walk', 0); } catch { /* anim optional */ } }).catch(() => {});
      this.group.add(m.object);
      this.ghost = m;
    } catch { this.ghost = null; }
  }
  private spawnGhostForHold() {
    this.ensureGhost();
    if (!this.ghost) return;
    const h = HOLDS[this.idx];
    const p = this.game.player.position;
    const dx = h.x - p.x, dz = h.z - p.z;
    const d = Math.hypot(dx, dz) || 1;
    this.ghostPos.set(h.x - (dx / d) * 11, DECK_Y, h.z - (dz / d) * 11);
    this.ghostPos.x = THREE.MathUtils.clamp(this.ghostPos.x, CX - 4.2, CX + 4.2);
    this.ghostPos.z = THREE.MathUtils.clamp(this.ghostPos.z, CZ - 13.5, CZ + 13.5);
    this.ghost.object.position.copy(this.ghostPos);
    this.ghost.object.visible = true;
    this.ghostOn = true; this.ghostShoved = false;
  }
  private start() {
    if (this.state !== 'idle' || !this.open() || this.game.dead) return;
    this.state = 'active'; this.idx = 0; this.timeLeft = RUN_S; this.swellWarned = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'ghost-ship-escape', text: 'Loot 3 holds, escape as she sinks' });
    this.game.bus.emit('crime', { kind: 'ghost-ship', heat: 60, position: this.game.player.position.clone() });
    this.addHeat(60);
    this.ship.position.y = 0; this.ship.rotation.set(0, 0, 0);
    this.placePlayer(HOLDS[0].x, HOLDS[0].z + 3, DECK_Y);
    this.spawnGhostForHold();
    this.game.hud.toast('GHOST SHIP', `Boarded - loot ${COUNT} holds, finish pays ${PAY.big} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
  }
  private lootHold() {
    if (this.state !== 'active') return;
    const h = HOLDS[this.idx];
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'ghost ship hold' });
    this.game.hud.toast(`${h.name} LOOTED`, `+${PAY.petty} dollars - ${this.idx + 1}/${COUNT}`);
    if (this.ghost) { this.ghost.object.visible = false; this.ghostOn = false; }
    this.idx++;
    if (this.idx >= COUNT) { this.finish(); return; }
    // storm swell: 30% per hold, costs 10 s
    if (Math.random() < SWELL_CHANCE) {
      this.timeLeft = Math.max(1, this.timeLeft - SWELL_COST);
      this.game.shake = Math.max(this.game.shake, 0.25);
      this.game.hud.toast('STORM SWELL', `The sea heaves - ${SWELL_COST} seconds lost`);
    }
    this.spawnGhostForHold();
    const nh = HOLDS[this.idx];
    this.placePlayer(nh.x, nh.z + 3, DECK_Y);
  }
  private finish() {
    this.state = 'sinking'; this.sinkT = 0;
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'ghost ship escape' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'ghost-ship-escape' });
    this.addHeat(-50);
    this.wins++; this.save();
    this.game.hud.toast('ESCAPED!', `The ghost ship sinks - +${PAY.big} dollars`);
    // jump clear to the shore side while she goes down
    this.placePlayer(CX + 20, CZ + 12, 1);
  }
  private end(ok: boolean, why: string) {
    if (this.state === 'idle') return;
    if (!ok) this.game.bus.emit('mission', { kind: 'fail', id: 'ghost-ship-escape' });
    this.state = 'idle'; this.idx = 0;
    if (this.ghost) { this.ghost.object.visible = false; this.ghostOn = false; }
    this.ring.setVisible(false);
    if (!ok) this.game.hud.toast('GHOST SHIP LOST', why);
  }
  private updateGhost(dt: number) {
    if (!this.ghost || !this.ghostOn || this.state !== 'active') return;
    const p = this.game.player.position;
    const dx = p.x - this.ghostPos.x, dz = p.z - this.ghostPos.z;
    const d = Math.hypot(dx, dz);
    if (d > 0.1) {
      const step = Math.min(d, 2.7 * dt);
      this.ghostPos.x += (dx / d) * step; this.ghostPos.z += (dz / d) * step;
      this.ghost.object.rotation.y = Math.atan2(dx, dz);
    }
    this.ghost.object.position.copy(this.ghostPos);
    try { this.ghost.update(dt); } catch { /* anim optional */ }
    if (!this.ghostShoved && d < 2.4) {
      this.ghostShoved = true;
      const px = dx / (d || 1), pz = dz / (d || 1);
      const nx = THREE.MathUtils.clamp(p.x + px * 5, CX - 4.2, CX + 4.2);
      const nz = THREE.MathUtils.clamp(p.z + pz * 5, CZ - 13.5, CZ + 13.5);
      this.placePlayer(nx, nz, DECK_Y);
      this.game.shake = Math.max(this.game.shake, 0.2);
      this.game.hud.toast('THE GHOST SHOVES YOU!', 'Dodge the captain - one shove per hold');
    }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    const open = this.open();
    this.group.visible = !far && open;
    if (far || !open) { this.setHud(''); return; }
    // idle bob
    if (this.state !== 'sinking') {
      const t = this.game.time;
      this.ship.position.y = Math.sin(t * 0.9) * 0.18;
      this.ship.rotation.z = Math.sin(t * 0.7) * 0.012;
      this.ship.rotation.x = Math.cos(t * 0.8) * 0.01;
    }
    for (let i = 0; i < this.deckBarrels.length; i++) this.deckBarrels[i].set(this.deckBarrelXZ[i][0], 1.775 + this.ship.position.y, this.deckBarrelXZ[i][1]);
    this.lanternMat.emissiveIntensity = 1.1 + Math.sin(this.game.time * 3.2) * 0.5;
    if (this.state === 'sinking') {
      this.sinkT += dt;
      this.ship.position.y -= dt * 1.1;
      this.ship.rotation.z += dt * 0.045;
      for (let i = 0; i < this.deckBarrels.length; i++) this.deckBarrels[i].set(this.deckBarrelXZ[i][0], 1.775 + this.ship.position.y, this.deckBarrelXZ[i][1]);
      if (this.sinkT > 7) {
        this.state = 'idle';
        this.ship.position.y = 0; this.ship.rotation.set(0, 0, 0);
        for (let i = 0; i < this.deckBarrels.length; i++) this.deckBarrels[i].set(this.deckBarrelXZ[i][0], 1.775, this.deckBarrelXZ[i][1]);
        this.ring.setVisible(false);
        this.setHud(`GHOST SHIP - back ${this.open() ? 'tonight' : '21:00-02:00'} - escapes ${this.wins}`);
      }
      return;
    }
    if (!this.game.dead) {
      const p = this.game.player.position;
      const interact = (this.game as any).interact;
      if (this.state === 'idle' && interact && !this.game.player.vehicle) {
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
          interact.offer({
            id: 'ghost-ship-board', x: CX, y: 1, z: CZ, r: 10, priority: 5, vehicleOk: true,
            label: `Board the ghost ship - finish pays ${PAY.big} dollars`,
            act: () => this.start(),
          });
        }
      }
      if (this.state === 'active' && interact) {
        const h = HOLDS[this.idx];
        this.blip.x = h.x; this.blip.z = h.z;
        this.game.frameBlips.push(this.blip);
        this.ring.set(h.x, DECK_Y + 0.1, h.z, 2.4); this.ring.setColor(0x7dff9a); this.ring.setVisible(true);
        interact.offer({
          id: `ghost-ship-hold-${this.idx}`, x: h.x, y: 1, z: h.z, r: 4.5, priority: 6, hold: HOLD_S, vehicleOk: true,
          label: `Loot ${h.name} ${this.idx + 1}/${COUNT} - hold to work - +${PAY.petty} dollars`,
          act: () => this.lootHold(),
        });
        this.timeLeft -= dt;
        if (this.timeLeft <= 0) { this.end(false, 'The ship slips beneath the waves'); return; }
        const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
        this.setHud(`GHOST SHIP - ${HOLDS[this.idx].name} ${this.idx + 1}/${COUNT} - ${mins}:${String(secs).padStart(2, '0')} left - finish ${PAY.big} dollars`);
      } else {
        this.ring.setVisible(false);
        this.setHud(open ? `GHOST SHIP - 3 holds, each ${PAY.petty} dollars, finish ${PAY.big} dollars - escapes ${this.wins}` : '');
      }
    }
    this.updateGhost(dt);
    if (this.state === 'active' && this.boatsBusy()) {
      // boarding from a real boat is allowed via vehicleOk; nothing extra needed
    }
  }
  busy(): boolean { return this.state === 'active' || this.state === 'sinking'; }
  debug() { return { active: this.state !== 'idle', visible: this.group.visible, state: this.state, index: this.idx, wins: this.wins, open: this.open() }; }
  private load() { try { const s = JSON.parse(localStorage.getItem(KEY) ?? '{}'); this.wins = Number(s.wins) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem(KEY, JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }
  dispose() {
    this.disposed = true;
    this.state = 'idle';
    if (this.ghost) {
      try { (this.ghost as any).dispose?.(); } catch { /* optional */ }
      this.ghost.object.removeFromParent(); this.ghost = null;
    }
    this.ring?.remove();
    this.hud?.remove();
    this.lanternMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).ghostShipEscape;
  }
}

interface BoatsLike { active?: unknown }
