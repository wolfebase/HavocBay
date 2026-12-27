import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = -144, CZ = 11; // hub 20 m east along the z=11 sidewalk, 20 m off the x=-164 road centre
const NEAR = 300;
const SPACING = 41; // block centres sit midway between roads (multiples of 82)
const OPEN_H = 15, CLOSE_H = 22;
const WIN_PCT = 0.6; // over 60% of 9 blocks = 6+
const HOLD_S = 20;
const ROUND_S = 240;
const MAX_RIVALS = 8;
const MY_COLOR = 0x35e0ff, RIVAL_COLOR = 0xff6b2a, NEUTRAL_COLOR = 0x3a4149;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

interface Rival { model: CharacterModel; x: number; z: number; yaw: number; target: number; wait: number; crew: number; }
interface Block { x: number; z: number; owner: number; } // 0 neutral, 1 player, 2 rival

export class ColourFloodTurf implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private blocks: Block[] = [];
  private discs!: InstBatch;
  private crates!: InstBatch;
  private hubRing: InstHandle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private disposed = false;
  private owners = 0;
  private holdT = 0;
  private roundT = 0;
  private dropCd = 0;
  private checkAcc = 0;
  private rivals: Rival[] = [];
  private car: Vehicle | null = null;
  private carCd = 0;
  private best = 0;
  private prevH = -1;

  constructor(private game: Game) {
    (game as any).colourFloodTurf = this;
    this.group.name = 'colour-flood-turf';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < 9; i++) {
      this.blocks.push({ x: CX + ((i % 3) - 1) * SPACING, z: CZ + (Math.floor(i / 3) - 1) * SPACING, owner: 0 });
    }
    // Dress the hub: crates, pallets and a FLOOD neon on the sidewalk, road kept clear.
    props.add(this.group, 'crates', { x: CX - 3.5, z: CZ + 1.2, rotY: 0.25, color: MY_COLOR });
    props.add(this.group, 'pallets', { x: CX + 3.6, z: CZ + 0.8, rotY: -0.2 });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 1.6, text: 'FLOOD', color: MY_COLOR });
    props.add(this.group, 'lamp', { x: CX + 6.5, z: CZ + 2.5 });
    props.add(this.group, 'lamp', { x: CX - 6.5, z: CZ + 2.5 });
    props.add(this.group, 'bench', { x: CX + 2.2, z: CZ + 3.6, rotY: -0.3 });
    props.add(this.group, 'cart', { x: CX - 5.8, z: CZ + 1.2, rotY: 0.5 });
    // One disc batch paints every block, one crate batch drops the coloured crates.
    this.discs = inst.batch('disc', 9, { owner: this.group });
    this.crates = inst.batch(prop('crateUnit'), 9, { owner: this.group });
    this.hubRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: MY_COLOR, owner: this.group });
    this.syncBlocks(true);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#aef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.hud.style.display = 'none';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try { this.best = Number(localStorage.getItem('havocbay-colour-flood-best')) || 0; } catch { /* first run */ }
  }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private wantedLevel(): number { try { return (this.game as any).wanted?.level ?? this.game.wanted?.level ?? 0; } catch { return 0; } }
  private addHeat(h: number) { try { (this.game as any).wanted?.addHeat(h); } catch { /* heat is a bonus */ } }

  private sound() { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); }

  private myCount(): number { let n = 0; for (const b of this.blocks) if (b.owner === 1) n++; return n; }

  private syncBlocks(force = false) {
    for (let i = 0; i < 9; i++) {
      const b = this.blocks[i];
      _m.compose(_p.set(b.x, 0.04, b.z), _q.identity(), _s.set(13, 0.1, 13));
      this.discs.setMatrixAt(i, _m);
      _c.setHex(b.owner === 1 ? MY_COLOR : b.owner === 2 ? RIVAL_COLOR : NEUTRAL_COLOR);
      this.discs.setColorAt(i, _c);
      const shown = b.owner !== 0;
      _m.compose(_p.set(b.x, shown ? 0.65 : -8, b.z), _q.identity(), _s.set(1.2, 1.3, 1.2));
      this.crates.setMatrixAt(i, _m);
      _c.setHex(b.owner === 1 ? MY_COLOR : RIVAL_COLOR);
      this.crates.setColorAt(i, _c);
      void force;
    }
  }

  private start() {
    if (this.active || !this.open() || this.game.dead) return;
    this.active = true; this.holdT = 0; this.roundT = ROUND_S; this.dropCd = 0;
    for (const b of this.blocks) b.owner = 0;
    this.syncBlocks();
    this.spawnRivals();
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'colour-flood', text: 'FLOOD: hold over 60% of the blocks for 20 seconds' });
    this.game.hud.toast('FLOOD START', 'Drop crates on blocks - hold 6 of 9 for 20 seconds');
    this.sound();
  }

  private stop(paid = false) {
    if (!this.active && !paid) return;
    this.active = false; this.holdT = 0;
    for (const r of this.rivals) { try { this.group.remove(r.model.object); } catch { /* already gone */ } }
    this.rivals.length = 0;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    for (const b of this.blocks) b.owner = 0;
    this.syncBlocks();
    this.setHud('');
    if (!paid) this.game.bus.emit('mission', { kind: 'abandon', id: 'colour-flood' });
  }

  private spawnRivals() {
    if ((this.game as any).pedestrians?.peds?.length) { /* city peds exist: rivals stay local, capped at 8 */ }
    this.rivals.length = 0;
    for (let i = 0; i < MAX_RIVALS; i++) {
      const start = this.blocks[i % 9];
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      try { model.applyLook(randomLook('gang', i % 2 === 1, () => 0.3 + i * 0.07)); } catch { /* default look */ }
      model.object.position.set(start.x, 0, start.z);
      model.whenReady.then(() => { if (!this.disposed) model.play('idle', 0); }).catch(() => {});
      this.group.add(model.object);
      this.rivals.push({ model, x: start.x, z: start.z, yaw: 0, target: (i + 4) % 9, wait: 1 + i * 0.4, crew: i % 2 });
    }
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 9, 0.9, CZ + 11.8), Math.PI / 2, RIVAL_COLOR);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private dropCrate(idx: number) {
    if (!this.active || this.dropCd > 0 || this.game.dead) return;
    const b = this.blocks[idx];
    if (b.owner === 1) return;
    const had = b.owner === 2;
    b.owner = 1;
    this.syncBlocks();
    this.sound();
    if (this.wantedLevel() > 2) {
      this.dropCd = 10;
      this.addHeat(10);
      this.game.hud.toast('HOT DROP', 'Over 2 stars: next drop in 10 s, +10 heat');
    } else {
      this.game.hud.toast(had ? 'BLOCK RECLAIMED' : 'BLOCK FLOODED', `${this.myCount()}/9 yours - hold 6 for 20 s`);
    }
    if (this.myCount() > this.best) {
      this.best = this.myCount();
      try { localStorage.setItem('havocbay-colour-flood-best', String(this.best)); } catch { /* private mode */ }
    }
  }

  private rivalFlip(idx: number) {
    const b = this.blocks[idx];
    if (b.owner === 2) return;
    b.owner = 2;
    this.syncBlocks();
    this.game.hud.toast('RIVALS FLOODED IT', `Block ${idx + 1} is theirs - drop a crate back`);
    this.setHud('');
  }

  private nearestBlock(): number {
    const p = this.game.player.position;
    let bestI = -1, bestD = 12 * 12;
    for (let i = 0; i < 9; i++) {
      const d = (p.x - this.blocks[i].x) ** 2 + (p.z - this.blocks[i].z) ** 2;
      if (d < bestD) { bestD = d; bestI = i; }
    }
    return bestI;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (this.dropCd > 0) this.dropCd -= d;
    const p = this.game.player.position;
    // Clock guard: showreel jumps are not a new day; only reset idle boards on open.
    const h = this.game.gfx.timeOfDay;
    if (this.prevH >= 0 && this.prevH < OPEN_H && h >= OPEN_H && !this.active) { for (const b of this.blocks) b.owner = 0; this.syncBlocks(); }
    this.prevH = h;

    // One offer: start at the hub, or drop a crate on the nearest block while a round runs.
    if (!this.game.dead && this.open()) {
      if (!this.active && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({ id: 'colour-flood-start', x: CX, y: 1, z: CZ, r: 8, priority: 3, vehicleOk: true, label: 'Start FLOOD round', act: () => this.start() });
      } else if (this.active) {
        const idx = this.nearestBlock();
        if (idx >= 0 && this.dropCd <= 0) {
          const b = this.blocks[idx];
          (this.game as any).interact?.offer({ id: 'colour-flood-drop', x: b.x, y: 1, z: b.z, r: 12, priority: 3, vehicleOk: true, label: `Drop FLOOD crate - block ${idx + 1}`, act: () => this.dropCrate(idx) });
        }
      }
    }
    if (!this.active) {
      if (this.hubRing) this.hubRing.setVisible(this.open());
      this.setHud('');
      this.frameBlips(this.open());
      return;
    }
    this.frameBlips(true);
    this.roundT -= d;
    // 1 Hz territory check: rivals claim the block they have reached, hold timer counts.
    this.checkAcc += d;
    if (this.checkAcc >= 1) {
      this.checkAcc = 0;
      for (const r of this.rivals) {
        const b = this.blocks[r.target];
        if ((r.x - b.x) ** 2 + (r.z - b.z) ** 2 < 36 && b.owner !== 2) this.rivalFlip(r.target);
      }
      if (this.myCount() >= 6) { // 6 of 9 = over 60%
        this.holdT += 1;
        if (this.holdT >= HOLD_S) { this.win(); return; }
      } else this.holdT = 0;
      if (this.roundT <= 0) {
        this.game.hud.toast('TIME UP', 'The rivals kept the paint');
        this.game.bus.emit('mission', { kind: 'fail', id: 'colour-flood' });
        this.stop();
      }
    }
    this.setHud(`FLOOD ${this.myCount()}/9  hold ${Math.max(0, Math.ceil(this.holdT))}/${HOLD_S}s  ${Math.max(0, Math.ceil(this.roundT))}s left${this.dropCd > 0 ? `  drop in ${Math.ceil(this.dropCd)}s` : ''}`);
    this.moveRivals(d);
    // Rival car: respawn a lookout van if the last one was wrecked / removed.
    if (!this.car || this.car.destroyed) { this.carCd -= d; if (this.carCd <= 0) { this.carCd = 20; this.spawnCar(); } }
  }

  private frameBlips(show: boolean) {
    if (!show) return;
    this.blip.color = this.active ? '#ff6b2a' : '#35e0ff';
    this.game.frameBlips.push(this.blip);
  }

  private moveRivals(d: number) {
    for (const r of this.rivals) {
      if (r.wait > 0) { r.wait -= d; if (r.wait <= 0) { r.target = Math.floor(Math.random() * 9); } continue; }
      const b = this.blocks[r.target];
      const dx = b.x - r.x, dz = b.z - r.z, dist = Math.hypot(dx, dz);
      if (dist < 4) { r.wait = 2 + Math.random() * 3; continue; }
      const speed = 3.4;
      r.yaw = Math.atan2(dx, dz);
      r.x += Math.sin(r.yaw) * speed * d;
      r.z += Math.cos(r.yaw) * speed * d;
      r.model.object.position.set(r.x, 0, r.z);
      r.model.object.rotation.y = r.yaw;
      try { r.model.locomote(speed); r.model.update(d); } catch { /* model not ready yet */ }
    }
  }

  private win() {
    const pay = PAY.gig;
    this.game.bus.emit('cash', { amount: pay, reason: 'colour flood' });
    this.game.hud.toast('FLOOD HELD', `+${pay} dollars - the blocks are yours`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'colour-flood' });
    this.sound();
    this.stop(true);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, blocks: this.myCount(), hold: Math.round(this.holdT), rivals: this.rivals.length, open: this.open(), best: this.best, wanted: this.wantedLevel(), cash: (this.game.player as any)?.cash ?? 0 };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const r of this.rivals) { try { this.group.remove(r.model.object); } catch { /* gone */ } }
    this.rivals.length = 0;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    try { this.discs?.dispose(); } catch { /* already gone */ }
    try { this.crates?.dispose(); } catch { /* already gone */ }
    try { this.hubRing?.remove(); } catch { /* already gone */ }
    this.hubRing = null;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && (m as any).geometry) (m as any).geometry.dispose(); });
    delete (this.game as any).colourFloodTurf;
  }
}
