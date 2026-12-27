/**
 * S893 - Night Ferry Ambush: board dark, loot light, leave by water.
 * At the night ferry dock (-432, 123, dock yard), 22:00-04:00, board the
 * standby ferry deck, then hold-to-loot 4 passenger bags in blipped order
 * (PAY.petty each). After the second bag the ferry horn sounds and a guard
 * ped sweeps the deck. Loot all 4 and reach the blipped escape boat within
 * 3 minutes to bank PAY.big and raise heat by one star.
 * FerryFleet is consulted with ?. only (its routes have no public API);
 * Boats boats[] is checked with ?. for flavour, the escape boat here is a
 * merged stand-in so the ambush works on every tier. Perf: one merged
 * deck/boat mesh, at most 4 bag meshes, one guard, one blip, one beam.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -432, CZ = 123;
const NEAR = 320, ROUND_SECONDS = 180, LOOT_HOLD = 1.5;
const BAG_PAY = PAY.petty;

interface BagSpot { name: string; x: number; z: number; y: number }

const BAG_DEFS: readonly { name: string; dx: number; dz: number }[] = [
  { name: 'Bow Locker', dx: -7, dz: -3 },
  { name: 'Starboard Bench', dx: 3, dz: -5 },
  { name: 'Stern Stairs', dx: 6, dz: 4 },
  { name: 'Wheelhouse Door', dx: -4, dz: 5 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  list.push(tint(g, hex));
}

export class NightFerryAmbush implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private bags: THREE.Mesh[] = [];
  private bagMats: THREE.MeshStandardMaterial[] = [];
  private bagGeo: THREE.BufferGeometry;
  private rings!: InstBatch;
  private beam!: InstHandle;
  private dockRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5555', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'loot' | 'escape' = 'loot';
  private idx = 0;
  private timeLeft = 0;
  private alarm = false;
  private guard: CharacterModel | null = null;
  private guardWp = 0;
  private guardT = 0;
  private caught = false;
  private runs = 0;
  private escape = { x: CX - 24, z: CZ + 18, y: 0 };
  private tmpM = new THREE.Matrix4();
  private tmpC = new THREE.Color();

  constructor(private game: Game) {
    (game as any).nightFerryAmbush = this;
    this.group.name = 'night-ferry-ambush';
    this.game.gfx.scene.add(this.group);
    const by = this.ground(CX, CZ);
    this.escape = this.findWaterSpot();
    this.bagGeo = new THREE.BoxGeometry(1.15, 0.75, 0.85).toNonIndexed();
    this.buildDeck(by);
    for (const d of BAG_DEFS) {
      const mat = mats.unique({ color: 0xb0894a, roughness: 0.85, emissive: 0xffaa33, emissiveIntensity: 0 });
      const m = new THREE.Mesh(this.bagGeo, mat);
      m.position.set(CX + d.dx, by + 0.45, CZ + d.dz);
      m.rotation.y = d.dx * 0.3;
      m.castShadow = false;
      m.visible = false;
      m.userData.noBatch = true;
      this.bags.push(m); this.bagMats.push(mat);
      this.group.add(m);
    }
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(2, 2, 2), color: 0xffd23f });
    this.rings.visible = false;
    this.beam = inst.add('beam', { x: CX, y: by, z: CZ, sx: 1.4, sy: 12, sz: 1.4, color: 0xff5555, owner: this.group, visible: false });
    this.dockRing = inst.add('ring', { x: CX, y: by + 0.08, z: CZ, scale: 3.2, color: 0xff5555, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3b3;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRun(false, 'You went down on the ferry'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'night-ferry', name: 'NIGHT FERRY', glyph: 'F', bg: '#7a1f1f',
        rows: () => [
          { t: 'Night Ferry Ambush', s: this.active ? `Bag ${Math.min(this.idx + 1, 4)}/4 - ${Math.ceil(Math.max(0, this.timeLeft))}s left` : '22:00-04:00 - board, loot 4 bags, escape by water', c: '#ff9a8a' },
          { t: 'Board the ferry', s: this.active ? 'Ambush live' : `4 bags x ${BAG_PAY} dollars, escape pays ${PAY.big} dollars`, act: () => this.board() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private ground(x: number, z: number) {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }

  /** Nearest open-water spot around the dock for the escape boat; falls back to a shore offset. */
  private findWaterSpot(): { x: number; z: number; y: number } {
    try {
      const city = this.game.city as any;
      if (typeof city?.isWater === 'function') {
        for (let r = 14; r <= 44; r += 4) {
          for (let a = 0; a < Math.PI * 2; a += Math.PI / 8) {
            const x = CX + Math.cos(a) * r, z = CZ + Math.sin(a) * r;
            if (city.isWater(x, z)) return { x, z, y: this.ground(x, z) };
          }
        }
      }
    } catch { /* no city water API */ }
    return { x: CX - 24, z: CZ + 18, y: this.ground(CX - 24, CZ + 18) };
  }

  private buildDeck(by: number) {
    const p: THREE.BufferGeometry[] = [];
    // standby ferry hull + deck + wheelhouse, moored at the dock
    box(p, 20, 1.6, 7.5, CX, by + 0.8, CZ, 0x3a4a52);
    box(p, 20.6, 0.5, 8.1, CX, by + 1.85, CZ, 0x8a5a3a);
    box(p, 5.5, 2.6, 6, CX - 6, by + 3.4, CZ, 0xc9c2b4);
    box(p, 5.7, 0.3, 6.2, CX - 6, by + 4.85, CZ, 0x1a7a8a);
    box(p, 1.6, 1.2, 0.2, CX - 6, by + 4, CZ - 3.05, 0x2fb8c8);
    box(p, 1.6, 1.2, 0.2, CX - 6, by + 4, CZ + 3.05, 0x2fb8c8);
    box(p, 4, 0.4, 2, CX + 6, by + 2.2, CZ, 0xd9d2c2); // gangplank
    box(p, 1.1, 1.1, 1.1, CX + 9, by + 0.55, CZ - 3, 0x7a5a34);
    box(p, 1.1, 1.1, 1.1, CX + 9, by + 1.65, CZ - 3, 0x9a7a3c);
    box(p, 0.35, 3.4, 0.35, CX - 9.5, by + 1.7, CZ - 3.4, 0x22262c); // lamp mast
    box(p, 0.35, 3.4, 0.35, CX + 9.5, by + 1.7, CZ + 3.4, 0x22262c);
    box(p, 0.5, 0.5, 0.5, CX - 9.5, by + 3.5, CZ - 3.4, 0xffd23f);
    box(p, 0.5, 0.5, 0.5, CX + 9.5, by + 3.5, CZ + 3.4, 0xffd23f);
    // escape boat
    const e = this.escape;
    box(p, 5, 0.9, 2.2, e.x, e.y + 0.6, e.z, 0x1a7a8a, 0.5);
    box(p, 5.2, 0.3, 2.4, e.x, e.y + 1.15, e.z, 0xc9b48a, 0.5);
    box(p, 0.7, 1.1, 0.7, e.x + 1.6, e.y + 1.6, e.z - 1, 0x22262c, 0.5);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.name = 'night-ferry-ambush-deck'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private isNight() { const h = this.game.gfx.timeOfDay; return h >= 22 || h < 4; }

  private ferryNote(): string {
    try {
      const d = this.game.feature('FerryFleet')?.debug?.() as any;
      if (d && Array.isArray(d.ferries) && d.ferries.length) return 'ferry fleet is running';
    } catch { /* no FerryFleet on this tier */ }
    try {
      const b = this.game.feature('Boats') as any;
      if (b && Array.isArray(b.boats) && b.boats.length) return 'escape boats are moored nearby';
    } catch { /* no Boats on this tier */ }
    return 'standby deck at the dock';
  }

  private playSnd(path: string, vol = 0.55) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* optional */ }
  }

  private board() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('NIGHT FERRY', 'Go to the ferry dock first'); return; }
    if (!this.isNight()) { this.game.hud.toast('NIGHT FERRY', 'The ambush only runs 22:00-04:00'); return; }
    this.active = true; this.phase = 'loot'; this.idx = 0; this.alarm = false;
    this.timeLeft = ROUND_SECONDS; this.caught = false;
    this.bags.forEach((b, i) => { b.visible = i === 0; });
    this.refreshRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'night-ferry-ambush', text: `Loot 4 bags on the night ferry - ${this.ferryNote()}` });
    this.game.hud.toast('BOARDED DARK', `Loot 4 bags in ${ROUND_SECONDS / 60} minutes - first bag is blipped`);
    this.playSnd('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.45);
  }

  private lootBag() {
    if (!this.active || this.phase !== 'loot' || this.idx >= BAG_DEFS.length) return;
    const d = BAG_DEFS[this.idx];
    this.game.bus.emit('cash', { amount: BAG_PAY, reason: `night ferry bag: ${d.name}` });
    this.game.hud.toast(`BAG LOOTED ${this.idx + 1}/4`, `${d.name} - +${BAG_PAY} dollars`);
    this.playSnd('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.5);
    this.bags[this.idx].visible = false;
    this.idx++;
    if (this.idx === 2 && !this.alarm) this.raiseAlarm();
    if (this.idx >= BAG_DEFS.length) this.startEscape();
    else { this.bags[this.idx].visible = true; this.refreshRings(); }
  }

  private raiseAlarm() {
    this.alarm = true;
    this.game.hud.toast('FERRY HORN!', 'A guard is sweeping the deck - stay clear of him');
    this.playSnd('/assets/audio/oga/vehicle/car_pack/Car_Horn.ogg', 0.7);
    this.spawnGuard();
  }

  private spawnGuard() {
    if (this.guard || this.disposed) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('police', false, () => 0.31));
      m.object.position.set(CX - 8, this.ground(CX, CZ), CZ - 3);
      m.whenReady.then(() => { if (!this.disposed && this.guard === m) m.play('walk', 0); }).catch(() => {});
      this.group.add(m.object);
      this.guard = m;
    } catch { this.guard = null; }
  }

  private startEscape() {
    this.phase = 'escape';
    this.refreshRings();
    this.game.hud.toast('DECK CLEAR!', 'All 4 bags looted - reach the blipped escape boat');
    this.playSnd('/assets/audio/kenney-interface-sounds/success_002.ogg', 0.5);
  }

  private escapeWin() {
    if (!this.active || this.phase !== 'escape') return;
    this.active = false; this.runs++;
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'night ferry ambush escape' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'night-ferry-ambush', text: `Escaped by boat - +${PAY.big} dollars` });
    try { this.game.wanted.addHeat(100); } catch { /* wanted optional */ }
    this.game.hud.toast('ESCAPED BY WATER!', `+${PAY.big} dollars - heat raised`);
    this.clearRun();
  }

  private endRun(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (!ok) this.game.bus.emit('mission', { kind: 'fail', id: 'night-ferry-ambush', text: why });
    this.game.hud.toast(ok ? 'RUN OVER' : 'CAUGHT ON THE FERRY', why);
    this.playSnd('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.45);
    this.clearRun();
  }

  private clearRun() {
    this.bags.forEach((b) => { b.visible = false; });
    this.bagMats.forEach((m) => { m.emissiveIntensity = 0; });
    this.rings.visible = false; this.beam.setVisible(false); this.dockRing.setVisible(true);
    this.removeGuard();
    this.setHud('');
  }

  private removeGuard() {
    if (!this.guard) return;
    this.group.remove(this.guard.object);
    this.guard = null;
  }

  private refreshRings() {
    this.rings.visible = this.active;
    for (let i = 0; i < BAG_DEFS.length; i++) {
      const d = BAG_DEFS[i];
      this.tmpM.makeTranslation(CX + d.dx, this.ground(CX + d.dx, CZ + d.dz) + 0.08, CZ + d.dz);
      this.rings.setMatrixAt(i, this.tmpM);
      this.rings.setColorAt(i, this.tmpC.setHex(i < this.idx ? 0x3cdc5a : i === this.idx && this.phase === 'loot' ? 0xff5555 : 0x9a917f));
    }
    if (this.phase === 'escape') {
      this.tmpM.makeTranslation(this.escape.x, this.escape.y + 0.08, this.escape.z);
      this.rings.setMatrixAt(0, this.tmpM);
      this.rings.setColorAt(0, this.tmpC.setHex(0x3cdc5a));
      for (let i = 1; i < 4; i++) this.rings.setColorAt(i, this.tmpC.setHex(0x9a917f));
    }
  }

  private updateGuard(dt: number) {
    if (!this.guard || this.caught) return;
    const g = this.guard.object;
    const wps: readonly [number, number][] = [
      [CX - 8, CZ - 3], [CX + 8, CZ - 3], [CX + 8, CZ + 4], [CX - 8, CZ + 4],
    ];
    const [tx, tz] = wps[this.guardWp % wps.length];
    const dx = tx - g.position.x, dz = tz - g.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.guardWp++; this.guardT = 0.6; return; }
    if (this.guardT > 0) { this.guardT -= dt; return; }
    const sp = 3.4;
    g.position.x += (dx / dist) * sp * dt;
    g.position.z += (dz / dist) * sp * dt;
    g.rotation.y = Math.atan2(dx, dz);
    try { this.guard.update(dt); } catch { /* model not ready yet */ }
    const p = this.game.player.position;
    if (Math.hypot(p.x - g.position.x, p.z - g.position.z) < 2.2) {
      this.caught = true;
      this.endRun(false, 'The guard caught you on deck - ambush blown');
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR && !this.active) { this.group.visible = false; return; }
    this.group.visible = true;
    const night = this.isNight();
    const p = this.game.player.position;
    const nearDock = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;
    if (!this.active) {
      this.dockRing.setVisible(night);
      if (night) {
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ff5555'; this.blip.size = 9;
        this.game.frameBlips.push(this.blip);
        if (!this.game.dead && !this.game.player.vehicle && nearDock) {
          (this.game as any).interact?.offer({
            id: 'night-ferry-board', x: CX, y: 1, z: CZ, r: 6, priority: 5,
            label: `Board the night ferry - 4 bags, escape pays ${PAY.big} dollars`,
            act: () => this.board(),
          });
          this.setHud(`NIGHT FERRY AMBUSH - board dark, loot 4 bags, leave by water - escape pays ${PAY.big} dollars`);
        } else this.setHud(night ? 'NIGHT FERRY AMBUSH - 22:00-04:00, board at the dock' : 'NIGHT FERRY AMBUSH - runs 22:00-04:00');
      } else this.setHud('NIGHT FERRY AMBUSH - runs 22:00-04:00');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRun(false, `The ferry left - ${this.idx} of 4 bags looted`); return; }
    if (this.phase === 'loot' && this.idx < BAG_DEFS.length) {
      const d = BAG_DEFS[this.idx];
      const bx = CX + d.dx, bz = CZ + d.dz;
      this.blip.x = bx; this.blip.z = bz; this.blip.color = '#ff5555'; this.blip.size = 9;
      this.game.frameBlips.push(this.blip);
      const pulse = 0.7 + Math.sin(this.game.time * 5) * 0.5;
      this.bagMats[this.idx].emissiveIntensity = pulse;
      this.beam.setTRS(bx, this.ground(bx, bz), bz, 1.3, 12, 1.3);
      this.beam.setVisible(true);
      if (!this.game.dead && !this.game.player.vehicle && (p.x - bx) ** 2 + (p.z - bz) ** 2 < 12.25) {
        (this.game as any).interact?.offer({
          id: 'night-ferry-loot', x: bx, y: 1.2, z: bz, r: 3.5, priority: 7, hold: LOOT_HOLD,
          label: `Loot bag ${this.idx + 1}/4 at ${d.name} - hold to work, +${BAG_PAY} dollars`,
          act: () => this.lootBag(),
        });
      }
      const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
      this.setHud(`${this.alarm ? 'GUARD SWEEPING - STAY CLEAR - ' : ''}LOOT BAG ${this.idx + 1}/4 - ${d.name} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - bx, p.z - bz))}m away`);
    } else {
      this.blip.x = this.escape.x; this.blip.z = this.escape.z; this.blip.color = '#3cdc5a'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      this.beam.setTRS(this.escape.x, this.escape.y, this.escape.z, 1.6, 12, 1.6);
      this.beam.setVisible(true);
      if (!this.game.dead && !this.game.player.vehicle && (p.x - this.escape.x) ** 2 + (p.z - this.escape.z) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: 'night-ferry-escape', x: this.escape.x, y: 1, z: this.escape.z, r: 4, priority: 8,
          label: `Escape by boat - +${PAY.big} dollars`,
          act: () => this.escapeWin(),
        });
      }
      const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
      this.setHud(`ESCAPE BY BOAT - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - this.escape.x, p.z - this.escape.z))}m away`);
    }
    this.updateGuard(dt);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, phase: this.phase, bagsLooted: this.idx,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), alarm: this.alarm, guard: !!this.guard,
      night: this.isNight(), runs: this.runs, escape: { x: Math.round(this.escape.x), z: Math.round(this.escape.z) },
      ferryFleet: !!this.game.feature('FerryFleet'), boats: !!this.game.feature('Boats'), x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeGuard();
    try { this.rings.dispose(); this.beam.remove(); this.dockRing.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.bagGeo.dispose();
    this.bagMats.forEach((m) => m.dispose());
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.bagGeo) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).nightFerryAmbush;
  }
}
