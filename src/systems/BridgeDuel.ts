import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 102, CZ = 339;
const NEAR = 300;
const START_X = 110, END_X = 196, RIVAL_X = 208;
const POCKETS = [
  { x: 132, z: 328.5 },
  { x: 156, z: 349.5 },
  { x: 180, z: 328.5 },
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _f = new THREE.Vector3();
const _fwd = new THREE.Vector3();

export class BridgeDuel implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private deckGroup = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff3344', size: 9 };
  private rings: InstBatch | null = null;
  private cones: InstBatch | null = null;
  private beam: ReturnType<typeof inst.add> | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private active = false;
  private passes = 0;
  private openIdx = 0;
  private pocketed = false;
  private hitCd = 0;
  private prevRivalX = RIVAL_X;
  private checkAcc = 0;
  private rival: Vehicle | null = null;
  private fallback: THREE.Group | null = null;
  private fallbackX = RIVAL_X;

  constructor(private game: Game) {
    (game as any).bridgeDuel = this;
    this.group.name = 'bridge-duel';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private hour(): number { const h = this.game.gfx.timeOfDay; return typeof h === 'number' && isFinite(h) ? h : 16; }
  private open(): boolean { return this.hour() >= 13 && this.hour() < 19; }
  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private build() {
    // Dressing on the sidewalk 11 m south of the deck centre (z = 339), clear of both lanes.
    props.add(this.group, 'gantry', { x: 116, z: CZ + 4, rotY: Math.PI / 2, text: 'ONE LANE DUEL', color: 0xff3344 });
    props.add(this.group, 'neon', { x: 102, y: 4.2, z: 350, text: 'DUEL', color: 0xff2244 });
    props.add(this.group, 'barrier', { x: 91, z: 350, rotY: Math.PI / 2, color: 0xff7722 });
    props.add(this.group, 'lamp', { x: 113, z: 350, color: 0xffe9a0 });
    props.add(this.group, 'crates', { x: 123, z: 350.5, color: 0xb08a4f });
    props.add(this.group, 'bench', { x: 102, z: 350.5, rotY: Math.PI });
    // Bridge deck + pocket pads (one merged mesh), rails + posts (one merged mesh).
    // The deck crosses live streets, so it is run-only: hidden until start().
    this.deckGroup.name = 'bridge-duel-deck';
    this.deckGroup.visible = false;
    this.group.add(this.deckGroup);
    const deck: THREE.BufferGeometry[] = [];
    const d = new THREE.BoxGeometry(END_X - START_X + 16, 0.18, 9.4).toNonIndexed(); d.translate(156, 0.09, CZ); deck.push(d);
    for (const p of POCKETS) { const pad = new THREE.BoxGeometry(9, 0.12, 6.5).toNonIndexed(); pad.translate(p.x, 0.13, p.z); deck.push(pad); }
    const deckGeo = mergeGeometries(deck, false); deck.forEach((g) => g.dispose());
    if (deckGeo) { this.myGeos.push(deckGeo); const mesh = new THREE.Mesh(deckGeo, mats.std({ color: 0x3a3f46, roughness: 0.9 })); mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.deckGroup.add(mesh); }
    const rail: THREE.BufferGeometry[] = [];
    for (const dz of [-4.8, 4.8]) { const r = new THREE.BoxGeometry(END_X - START_X + 16, 1.0, 0.3).toNonIndexed(); r.translate(156, 0.55, CZ + dz); rail.push(r); }
    for (let x = START_X - 8; x <= END_X + 8; x += 8) for (const dz of [-4.8, 4.8]) { const post = new THREE.BoxGeometry(0.3, 1.2, 0.3).toNonIndexed(); post.translate(x, 0.6, CZ + dz); rail.push(post); }
    const railGeo = mergeGeometries(rail, false); rail.forEach((g) => g.dispose());
    if (railGeo) { this.myGeos.push(railGeo); const mesh = new THREE.Mesh(railGeo, mats.std({ color: 0x9aa3ad, roughness: 0.4, metalness: 0.7 })); mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.deckGroup.add(mesh); }
    // Pocket markers: one ring batch + one cone batch, open pocket green, closed red with a cone guard.
    this.rings = inst.batch('ring', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(3.4, 3.4, 3.4) });
    this.cones = inst.batch(prop('coneUnit'), 3, { owner: this.group, base: new THREE.Matrix4().makeScale(0.7, 1.1, 0.7) });
    for (let i = 0; i < 3; i++) {
      _m.makeTranslation(POCKETS[i].x, 0.07, POCKETS[i].z); this.rings.setMatrixAt(i, _m);
      _m.makeTranslation(POCKETS[i].x + 3.4, 0, POCKETS[i].z); this.cones.setMatrixAt(i, _m);
    }
    this.beam = inst.add('beam', { x: POCKETS[0].x, y: 0, z: POCKETS[0].z, sx: 1.6, sy: 16, sz: 1.6, color: 0x3cdc5a, owner: this.group });
    this.paintPockets();
    // Deck, pocket rings / cones and beam stay hidden until a duel starts.
    if (this.rings) this.rings.visible = false;
    if (this.cones) this.cones.visible = false;
    this.beam.setVisible(false);
  }

  private paintPockets() {
    if (!this.rings || !this.cones || !this.beam) return;
    for (let i = 0; i < 3; i++) {
      this.rings.setColorAt(i, _c.setHex(i === this.openIdx ? 0x3cdc5a : 0xff4433));
      this.cones.handles[i].setVisible(i !== this.openIdx);
    }
    this.beam.set(POCKETS[this.openIdx].x, 0, POCKETS[this.openIdx].z, 1.6);
    this.beam.setColor(0x3cdc5a);
  }

  private trySpawnRival(): boolean {
    const spawn = (this.game as any).spawnVehicle;
    if (typeof spawn !== 'function') return false;
    try {
      const kind = 'muscle' in VEHICLE_SPECS ? 'muscle' : 'sports';
      const v = spawn.call(this.game, kind, new THREE.Vector3(RIVAL_X, 0.9, CZ), -Math.PI / 2, 0xd8322a) as Vehicle | null;
      if (!v) return false;
      v.driver = 'ai'; v.input.handbrake = false; v.input.throttle = 0; v.input.steer = 0;
      this.rival = v; this.prevRivalX = RIVAL_X;
      return true;
    } catch { return false; }
  }

  private spawnFallbackRival() {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(1.85, 0.55, 4.3).toNonIndexed(); body.translate(0, 0.55, 0); parts.push(body);
    const cabin = new THREE.BoxGeometry(1.6, 0.5, 2.1).toNonIndexed(); cabin.translate(0, 1.05, -0.2); parts.push(cabin);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const g = new THREE.Group();
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0xd8322a, roughness: 0.4, metalness: 0.5 }));
    mesh.castShadow = false; g.add(mesh);
    g.position.set(this.fallbackX, 0, CZ); g.rotation.y = -Math.PI / 2;
    this.group.add(g);
    this.fallback = g;
  }

  private resetRival() {
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) {
      try { this.rival.driver = null; this.rival.input.throttle = 0; this.rival.input.steer = 0; this.rival.input.handbrake = true; this.game.removeVehicle(this.rival); } catch { /* gone */ }
    }
    this.rival = null;
    if (this.fallback) { this.group.remove(this.fallback); this.fallback = null; }
    this.pocketed = false; this.prevRivalX = RIVAL_X;
    let next = this.openIdx;
    while (next === this.openIdx) next = Math.floor(Math.random() * 3);
    this.openIdx = next;
    this.paintPockets();
    if (!this.trySpawnRival()) { this.fallbackX = RIVAL_X; this.spawnFallbackRival(); }
  }

  private rivalPos(out: THREE.Vector3): THREE.Vector3 {
    if (this.rival && !this.rival.destroyed) return out.copy(this.rival.position);
    return out.set(this.fallbackX, 0, CZ);
  }

  private start() {
    if (this.active || this.disposed) return;
    if (!this.game.player.vehicle) { this.game.hud.toast('NEED A CAR', 'Get in a car, then start the duel'); return; }
    if (!this.open()) { this.game.hud.toast('DUEL CLOSED', 'Bridge duels run 13:00-19:00'); return; }
    this.active = true; this.passes = 0; this.pocketed = false; this.hitCd = 0;
    this.deckGroup.visible = true;
    if (this.rings) this.rings.visible = true;
    if (this.cones) this.cones.visible = true;
    if (this.beam) this.beam.setVisible(true);
    this.openIdx = Math.floor(Math.random() * 3);
    this.paintPockets();
    if (!this.trySpawnRival()) { this.fallbackX = RIVAL_X; this.spawnFallbackRival(); }
    this.game.bus.emit('mission', { kind: 'start', id: 'bridge-duel', text: 'Bridge Duel: 4 pocket passes' });
    this.game.hud.toast('BRIDGE DUEL', 'Dive into the green pocket as he closes');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private stop(banked: boolean) {
    if (!this.active) return;
    this.active = false;
    this.deckGroup.visible = false;
    if (this.rings) this.rings.visible = false;
    if (this.cones) this.cones.visible = false;
    if (this.beam) this.beam.setVisible(false);
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) {
      try { this.rival.driver = null; this.rival.input.throttle = 0; this.rival.input.steer = 0; this.rival.input.handbrake = true; this.game.removeVehicle(this.rival); } catch { /* gone */ }
    }
    this.rival = null;
    if (this.fallback) { this.group.remove(this.fallback); this.fallback = null; }
    this.setHud('');
    if (banked) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'bridge duel' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'bridge-duel' });
      this.game.hud.toast('DUEL BANKED', `${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'abandon', id: 'bridge-duel' });
    }
  }

  private driveRival(dt: number) {
    if (this.hitCd > 0) {
      if (this.rival) { this.rival.input.throttle = 0; this.rival.input.steer = 0; this.rival.input.handbrake = true; }
      return;
    }
    if (this.fallback) { this.fallbackX -= 13 * dt; this.fallback.position.x = this.fallbackX; return; }
    const v = this.rival; if (!v || v.destroyed) return;
    const dx = 98 - v.position.x, dz = CZ - v.position.z;
    const f = v.forward(_fwd);
    const crossY = f.z * dx - f.x * dz;
    v.input.steer = THREE.MathUtils.clamp(-crossY * 0.12, -1, 1);
    v.input.throttle = Math.abs(crossY) > Math.hypot(dx, dz) * 0.85 ? 0.25 : v.speed < 13 ? 1 : v.speed > 15 ? -0.3 : 0.3;
    v.input.handbrake = false;
  }

  private pocketCheck() {
    const rv = this.rivalPos(_f);
    const px = this.game.player.position.x, pz = this.game.player.position.z;
    const rx = rv.x;
    // Head-on hit: closing into the rival on the road.
    if (this.hitCd <= 0 && this.game.player.vehicle && Math.abs(px - rx) < 5.2 && Math.abs(pz - CZ) < 4.5) {
      this.hitCd = 10;
      try { (this.game as any).wanted?.addHeat?.(15); } catch { /* wanted missing */ }
      this.game.hud.toast('HEAD-ON!', '10 seconds and 15 heat');
      this.game.bus.emit('mission', { kind: 'fail', id: 'bridge-duel' });
      return;
    }
    const pocket = POCKETS[this.openIdx];
    // Rival just swept over the open pocket's x.
    if (!this.pocketed && this.prevRivalX > pocket.x && rx <= pocket.x) {
      this.pocketed = Math.abs(px - pocket.x) < 5 && Math.abs(pz - pocket.z) < 4.5;
      if (this.pocketed) this.game.hud.toast('POCKETED', 'Rejoin behind him');
    }
    // Rejoin behind the rival (east of him, back on the lane) banks a pass.
    if (this.pocketed && Math.abs(pz - CZ) < 3.5 && px > rx + 2) {
      this.passes++;
      this.game.hud.toast(`CLEAN PASS ${this.passes}/4`, this.passes >= 4 ? 'Duel banked' : 'Next pocket opens');
      if (this.passes >= 4) { this.stop(true); return; }
      this.resetRival();
      return;
    }
    // Rival got past the player without a pocket dive.
    if (!this.pocketed && rx < px - 4 && px > START_X && px < END_X + 8) {
      this.game.hud.toast('MISSED', 'Rival got past you');
      this.resetRival();
      return;
    }
    if (rx < 104) this.resetRival();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.active) {
      this.setHud('');
      this.deckGroup.visible = false;
      if (this.rings) this.rings.visible = false;
      if (this.cones) this.cones.visible = false;
      if (this.beam) this.beam.setVisible(false);
      if (this.open() && !this.game.dead && (p.x - START_X) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'bridge-duel-start', x: START_X, y: 1, z: CZ, r: 6, priority: 3, vehicleOk: true,
          label: `Bridge Duel - 4 pocket passes for ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    // Duel live: 10 Hz pocket logic only while on the bridge; rival drives every frame.
    this.checkAcc += dt;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      if (this.hitCd <= 0 && p.x > START_X - 8 && p.x < END_X + 16 && (this.rival || this.fallback)) this.pocketCheck();
    }
    if (this.hitCd > 0) {
      this.hitCd -= dt;
      this.setHud(`HEAD-ON PENALTY ${Math.ceil(Math.max(0, this.hitCd))}s`);
      if (this.hitCd <= 0) this.resetRival();
    } else {
      this.driveRival(dt);
      this.setHud(`BRIDGE DUEL ${this.passes}/4 - green pocket ${this.openIdx + 1} of 3`);
    }
    if (this.game.dead || !this.game.player.vehicle) this.stop(false);
    else if (p.x < START_X - 30 || p.x > END_X + 40 || Math.abs(p.z - CZ) > 40) this.stop(false);
    this.prevRivalX = this.rivalPos(_f).x;
  }

  debug() { return { active: this.active, visible: this.group.visible, passes: this.passes, openPocket: this.openIdx + 1, open: this.open() }; }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.rings?.dispose(); this.rings = null;
    this.cones?.dispose(); this.cones = null;
    this.beam?.remove(); this.beam = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    delete (this.game as any).bridgeDuel;
  }
}
