/**
 * S3326 - The Fortuna Bridge Deck Gauntlet: the deck is the track, not the road.
 * On the real Fortuna Bridge deck (x=-410, z 850-940, ~16 m up) a rival car
 * patrols the single open lane and changes lanes on its own. You thread 6 gap
 * rings in the lane the rival has vacated. A ring crossed while the rival is in
 * your lane costs 10 s and breaks clean; forcing past the rival raises heat.
 * Entry is PAY.petty; all 6 clean pays PAY.job, all 6 dirty refunds the entry.
 * One shoulder offer (hold), one marshal, one merged gantry, one SharedInst
 * batch of gap rings. Rival car exists only while a run is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { bridgeDeckAt } from '../world/IslandLayout';

const CX = -410, CZ = 900, DECK_Y = 16;
const NEAR = 300;
const RUN_S = 180, PENALTY_S = 10, GAPS = 6;
const LANES = [-3.2, 0, 3.2]; // x offsets from deck centre
const GAP_Z: number[] = [];
for (let i = 0; i < GAPS; i++) GAP_Z.push(932 - i * 16);
const START = { x: CX + 11.5, z: 908 }; // east shoulder, by the marshal
const RIVAL_Z0 = 852, RIVAL_Z1 = 948, RIVAL_SPEED = 11;

const tint = (g: THREE.BufferGeometry, hex: number) => {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
};
const boxAt = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number) => {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  return tint(g, hex);
};
const deckYAt = (z: number) => bridgeDeckAt(CX, z) ?? DECK_Y;

export class BridgeDeckGauntlet implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private marshal: CharacterModel | null = null;
  private rival: Vehicle | null = null;
  private blip: Blip = { x: START.x, z: START.z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private idx = 0; // next gap to thread
  private clean = true;
  private gapAcc = 0;
  private rivalLane = 1; // index into LANES
  private rivalDir = 1; // +1 southbound (z up), -1 northbound
  private rivalZ = RIVAL_Z0 + 8;
  private laneT = 5;
  private forcedCd = 0;
  private elapsed = 0;
  private readonly _m = new THREE.Matrix4();
  private readonly _c = new THREE.Color();
  private readonly _fwd = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).bridgeDeckGauntlet = this;
    this.group.name = 'bridge-deck-gauntlet';
    this.game.gfx.scene.add(this.group);
    this.buildGantry();
    this.buildShoulder();
    this.buildMarshal();
    this.rings = inst.batch('ring', GAPS, { owner: this.group, base: new THREE.Matrix4().makeScale(2.4, 2.4, 2.4) });
    this.paintRings();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'Down on the deck - gauntlet over'); });
  }

  private buildGantry() {
    const y = deckYAt(CZ);
    const parts: THREE.BufferGeometry[] = [];
    for (const s of [-1, 1]) {
      parts.push(boxAt(CX + s * 11.5, y + 3, CZ, 0.7, 6, 0.7, 0x3a4048)); // shoulder posts
      parts.push(boxAt(CX + s * 11.5, y + 0.4, CZ, 1.4, 0.8, 1.4, 0x232830)); // feet
    }
    parts.push(boxAt(CX, y + 6.2, CZ, 23.6, 0.7, 0.7, 0x55606c)); // crossbeam
    parts.push(boxAt(CX, y + 7.4, CZ, 14, 1.1, 0.5, 0xffd23f)); // sign panel
    parts.push(boxAt(CX - 4.5, y + 5.2, CZ, 1.6, 0.5, 0.3, 0xff5533));
    parts.push(boxAt(CX + 4.5, y + 5.2, CZ, 1.6, 0.5, 0.3, 0x3cdc5a));
    for (let i = 0; i < 5; i++) parts.push(boxAt(CX - 4 + i * 2, y + 6.2, CZ + 0.45, 1.1, 0.45, 0.06, i % 2 ? 0x1d2126 : 0xffd23f));
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.5 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildShoulder() {
    const y = deckYAt(START.z);
    const ey = deckYAt(906), wy = deckYAt(890), cy = deckYAt(916);
    props.add(this.group, 'neon', { x: CX + 11.6, y: ey + 3.4, z: 906, rotY: -Math.PI / 2, text: 'DECK', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 11.5, y: wy, z: 890, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 11.5, y: deckYAt(884), z: 884, rotY: -Math.PI / 2, color: 0x9ad8ff });
    props.add(this.group, 'cones', { x: CX + 11.2, y: cy, z: 916, rotY: Math.PI / 2, color: 0xff7722 });
  }

  private buildMarshal() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.37));
    m.object.position.set(START.x - 0.6, deckYAt(START.z), START.z + 1.2);
    m.object.rotation.y = -Math.PI / 2; // faces the deck
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.marshal = m;
  }

  private paintRings() {
    for (let i = 0; i < GAPS; i++) {
      const lane = i % 3; // rest positions cycle lanes; the live gap is shown in its own lane
      this._m.makeTranslation(CX + LANES[lane], deckYAt(GAP_Z[i]) + 0.15, GAP_Z[i]);
      this.rings.setMatrixAt(i, this._m);
      this.rings.setColorAt(i, this._c.setHex(this.active ? (i < this.idx ? 0x3cdc5a : i === this.idx ? 0xffd23f : 0x3a7ab8) : 0x3a7ab8));
    }
  }

  private spawnRival() {
    const kind = 'muscle' in VEHICLE_SPECS ? 'muscle' : 'sports';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX + LANES[this.rivalLane], deckYAt(this.rivalZ) + 0.9, this.rivalZ), this.rivalDir > 0 ? 0 : Math.PI, 0xd8322a);
      if (!v) return;
      v.driver = 'ai'; v.input.handbrake = false; v.input.throttle = 0; v.input.steer = 0;
      this.rival = v;
    } catch { this.rival = null; }
  }

  private removeRival() {
    const v = this.rival;
    this.rival = null;
    if (v && !v.destroyed && this.game.player.vehicle !== v) {
      try { v.driver = null; v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
    }
  }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'bridge deck gauntlet entry')) this.game.hud.toast('ENTRY WAIVED', 'No cash - this run is on the house');
    this.active = true; this.timeLeft = RUN_S; this.idx = 0; this.clean = true;
    this.rivalLane = 1; this.rivalDir = 1; this.rivalZ = RIVAL_Z0 + 8; this.laneT = 5; this.forcedCd = 0; this.gapAcc = 0;
    this.spawnRival();
    this.paintRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'bridge-deck-gauntlet', text: 'Thread 6 gaps - mind the rival lane' });
    this.game.hud.toast('DECK GAUNTLET', `${RUN_S / 60} minutes - 6 gaps - clean pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, deckYAt(CZ), CZ) }); } catch { /* audio optional */ }
  }

  stop() { if (this.active) this.end(false, 'Gauntlet called off'); }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.removeRival();
    this.setHud('');
    this.paintRings();
    if (ok) {
      if (this.clean) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'bridge deck gauntlet - clean run' });
        this.game.hud.toast('GAUNTLET BANKED', `Clean run - ${PAY.job} dollars`);
      } else {
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'bridge deck gauntlet - entry back' });
        this.game.hud.toast('GAUNTLET BANKED', `Dirty run - entry back ${PAY.petty} dollars`);
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'bridge-deck-gauntlet' });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bridge-deck-gauntlet' });
      this.game.hud.toast('GAUNTLET FAILED', why);
    }
  }

  private driveRival(dt: number) {
    this.laneT -= dt;
    if (this.laneT <= 0) {
      this.laneT = 6 + Math.random() * 3.5; // rival changes lane on its own, about every 6-9 s
      const next = Math.floor(Math.random() * 3);
      if (next !== this.rivalLane) this.rivalLane = next;
    }
    this.rivalZ += this.rivalDir * RIVAL_SPEED * dt;
    if (this.rivalZ > RIVAL_Z1) { this.rivalDir = -1; this.rivalZ = RIVAL_Z1; }
    if (this.rivalZ < RIVAL_Z0) { this.rivalDir = 1; this.rivalZ = RIVAL_Z0; }
    const v = this.rival;
    if (!v || v.destroyed) return;
    const tx = CX + LANES[this.rivalLane], tz = this.rivalZ + this.rivalDir * 28;
    const f = v.forward(this._fwd);
    const crossY = f.z * (tx - v.position.x) - f.x * (tz - v.position.z);
    v.input.steer = THREE.MathUtils.clamp(-crossY * 0.12, -1, 1);
    v.input.throttle = Math.abs(v.speed) < RIVAL_SPEED ? 1 : Math.abs(v.speed) > RIVAL_SPEED + 1.5 ? -0.3 : 0.35;
    v.input.handbrake = false;
  }

  private checkGap10Hz() {
    if (this.idx >= GAPS) return;
    const p = this.game.player.position;
    const gz = GAP_Z[this.idx];
    if (Math.abs(p.x - (CX + LANES[this.idx % 3])) < 3.1 && Math.abs(p.z - gz) < 3.1) {
      const hit = this.rivalLane === this.idx % 3;
      if (hit) {
        this.clean = false;
        this.timeLeft = Math.max(0, this.timeLeft - PENALTY_S);
        try { this.game.wanted.addHeat(25); } catch { /* wanted missing */ }
        this.game.hud.toast(`GAP ${this.idx + 1} - RIVAL IN YOUR LANE`, `-${PENALTY_S}s and 25 heat`);
      } else {
        this.game.hud.toast(`GAP ${this.idx + 1} THREADED`, `${GAPS - this.idx - 1} to go`);
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: p }); } catch { /* audio optional */ }
      }
      this.idx++;
      this.paintRings();
      if (this.idx >= GAPS) this.end(true, '');
    }
  }

  busy() { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near || this.active;
    if (!near && !this.active) { this.setHud(''); return; }
    this.elapsed += dt;
    const p = this.game.player.position;
    const onShoulder = Math.abs(p.x - START.x) < 6 && Math.abs(p.z - START.z) < 6 && Math.abs(p.y - deckYAt(START.z)) < 4;

    if (!this.active) {
      if (onShoulder && !this.game.dead) {
        this.blip.x = START.x; this.blip.z = START.z;
        this.game.frameBlips.push(this.blip);
        (this.game as any).interact?.offer({
          id: 'bridge-deck-gauntlet-start', x: START.x, y: deckYAt(START.z) + 1, z: START.z, r: 6, priority: 6, hold: 1, vehicleOk: true,
          label: `Start Deck Gauntlet - entry ${PAY.petty} dollars, clean finish ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud(`DECK GAUNTLET - entry ${PAY.petty} dollars - 6 gaps - clean finish ${PAY.job} dollars`);
      } else this.setHud('');
      if (this.marshal && near) this.marshal.update(dt);
      return;
    }

    if (this.game.dead) { this.end(false, 'Down on the deck - gauntlet over'); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'Out of time - the deck goes quiet'); return; }
    this.driveRival(dt);
    if (this.marshal) this.marshal.update(dt);

    // Forced pass: squeezing past the rival in its lane raises heat.
    if (this.forcedCd > 0) this.forcedCd -= dt;
    const v = this.game.player.vehicle;
    if (v && this.rival && !this.rival.destroyed && this.forcedCd <= 0
      && Math.abs(v.position.x - this.rival.position.x) < 3 && Math.abs(v.position.z - this.rival.position.z) < 5) {
      this.forcedCd = 5;
      try { this.game.wanted.addHeat(20); } catch { /* wanted missing */ }
      this.game.hud.toast('FORCED PASS', 'Too close to the rival - 20 heat');
    }

    // Gap check at 10 Hz only while live.
    this.gapAcc += dt;
    if (this.gapAcc >= 0.1) { this.gapAcc = 0; this.checkGap10Hz(); }
    if (!this.active) return; // checkGap may have banked the run
    const next = this.idx < GAPS ? this.idx + 1 : GAPS;
    this.blip.x = CX + LANES[this.idx % 3]; this.blip.z = GAP_Z[Math.min(this.idx, GAPS - 1)]; this.blip.color = '#ffd23f';
    this.game.frameBlips.push(this.blip);
    this.setHud(`DECK GAUNTLET ${next}/${GAPS} - ${Math.ceil(this.timeLeft)}s - ${this.clean ? 'clean' : 'dirty'} - rival lane ${this.rivalLane + 1}`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, idx: this.idx, timeLeft: Math.round(this.timeLeft), clean: this.clean, rivalLane: this.rivalLane, hasRival: !!this.rival };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.removeRival();
    this.rings?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).bridgeDeckGauntlet;
  }
}
