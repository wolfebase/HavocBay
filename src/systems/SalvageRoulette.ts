import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 451, CZ = -215;          // anchor, 31 m south of the z = -246 road
const BZ = -215;                    // sidewalk bay, 31 m off the z = -246 road
const DESK_X = 447, DESK_Z = BZ;
const NEAR = 300;
const CRATE_COST = 20;
const BASE_VALUE = 15;               // bare chassis
const COMPLETE_BONUS = 20;
const FLIP_GOAL = 200;
const OPEN_H = 9, CLOSE_H = 19;
const SLOTS = ['Engine', 'Wheels', 'Body', 'Battery'] as const;
const COLORS = [0xd8322a, 0x2a6fd8, 0x35a04a, 0xe8a21c, 0x8a4fd8, 0x3fc6c6];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Slot { name: string; value: number | null; tier: '' | 'dud' | 'ok' | 'great' }

export class SalvageRoulette implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // pad, neon, barrier, cones: run only
  private pointer: THREE.Mesh | null = null;
  private ring: InstHandle;
  private crates!: InstBatch;
  private blip: Blip = { x: CX, z: BZ, color: '#ffb02e', size: 8 };
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private building = false;
  private slots: Slot[] = SLOTS.map((name) => ({ name, value: null, tier: '' }));
  private invested = 0;
  private car: Vehicle | null = null;
  private shell: THREE.Group | null = null;
  private shellGeos: THREE.BufferGeometry[] = [];
  private best = 0;
  private flips = 0;

  constructor(private game: Game) {
    (game as any).salvageRoulette = this;
    this.group.name = 'salvage-roulette';
    this.runGroup.name = 'salvage-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.load();
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb02e;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: BZ + 3, scale: 4.2, color: 0xffb02e, owner: this.group });
    this.crates = inst.batch('box', 4, { owner: this.group, color: 0x8a6a40 });
    this.refreshCrates();
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'salvage', name: 'SALVAGE', glyph: 'S', bg: '#b07a1e',
        rows: () => [
          { t: 'Blind crate draw', s: this.building ? `Worth ${this.value()} dollars - ${this.remaining()} blind left` : `Open ${OPEN_H}:00-${CLOSE_H}:00`, c: '#ffb02e' },
          { t: 'Start a build', s: 'Free wreck, crates 20 dollars', act: () => this.start() },
        ],
      });
    }
  }

  private tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const c = new THREE.Color(hex), n = g.attributes.position.count, arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3)); return g;
  }
  private part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rz = 0) {
    const o = this.tint(g.toNonIndexed(), hex); if (rz) o.rotateZ(rz); o.translate(x, y, z); parts.push(o);
  }

  private build() {
    props.add(this.group, 'desk', { x: DESK_X, z: DESK_Z, rotY: Math.PI / 2, text: 'DRAW' });
    props.add(this.group, 'lamp', { x: CX + 6, z: BZ + 1, color: 0xffb02e });
    props.add(this.group, 'tyres', { x: CX + 5.5, z: BZ - 4.5, color: 0xd8322a });
    this.buildWheel();
    // run only: pad, neon, barrier, cones (the wreck car itself spawns only in start())
    props.add(this.runGroup, 'neon', { x: CX, y: 4.2, z: BZ - 5.5, text: 'DRAW', color: 0xffb02e });
    props.add(this.runGroup, 'barrier', { x: CX - 6, z: BZ + 4, rotY: Math.PI / 2, color: 0xffb02e });
    props.add(this.runGroup, 'cones', { x: CX + 6.5, z: BZ + 5, rotY: 0, color: 0xffb02e });
    const pad = new THREE.BoxGeometry(9, 0.12, 5).toNonIndexed();
    pad.translate(CX, 0.06, BZ + 3);
    const geo = mergeGeometries([pad], false);
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x6b7076, roughness: 0.95 }));
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
      this.shellGeos.push(geo);
    }
  }

  /** Tractor-wheel fortune wheel, 2.6 m high, on old beams; four numbered crates in front. */
  private buildWheel() {
    const wx = CX, wz = BZ - 2.2, cy = 1.4;
    const muted = [0x8d4f3f, 0x3f5a47, 0xefe4cc, 0x6b4a33, 0xb8924e, 0x4a525c, 0x9a6b4f, 0x5d7052];
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      this.part(parts, new THREE.BoxGeometry(1.05, 1.45, 0.14), muted[i % muted.length], Math.sin(a) * 0.85, cy + Math.cos(a) * 0.85, 0, a);
    }
    const rim = new THREE.TorusGeometry(1.32, 0.09, 8, 24).toNonIndexed();
    rim.translate(0, cy, 0); this.tint(rim, 0x3a3d42); parts.push(rim);
    const hub = new THREE.CylinderGeometry(0.28, 0.28, 0.3, 12).toNonIndexed();
    hub.rotateX(Math.PI / 2); hub.translate(0, cy, 0); this.tint(hub, 0xb8924e); parts.push(hub);
    for (let i = 0; i < 6; i++) this.part(parts, new THREE.BoxGeometry(0.1, 1.25, 0.1), 0x6b4a33, Math.sin(i * 1.05) * 0.62, cy + Math.cos(i * 1.05) * 0.62, 0, i * 1.05);
    // old-beam frame: two A-legs and an axle beam
    this.part(parts, new THREE.BoxGeometry(0.18, 1.9, 0.18), 0x6b4a33, -0.8, 0.9, 0.35, 0.25);
    this.part(parts, new THREE.BoxGeometry(0.18, 1.9, 0.18), 0x6b4a33, 0.8, 0.9, 0.35, -0.25);
    this.part(parts, new THREE.BoxGeometry(0.18, 1.9, 0.18), 0x6b4a33, -0.8, 0.9, -0.35, -0.25);
    this.part(parts, new THREE.BoxGeometry(0.18, 1.9, 0.18), 0x6b4a33, 0.8, 0.9, -0.35, 0.25);
    this.part(parts, new THREE.BoxGeometry(2.0, 0.16, 0.16), 0x4a3520, 0, 1.35, 0);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.shellGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.position.set(wx, 0, wz); mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // leather pointer above the wheel, clicks as it sways
    const pm = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.55, 0.06), mats.std({ color: 0x7a4a2e, roughness: 0.9 }));
    pm.position.set(wx, cy + 1.45, wz + 0.15); pm.castShadow = false;
    this.group.add(pm); this.pointer = pm;
    // numbered plates in front of the four sealed crates
    const plates: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) { const g = new THREE.BoxGeometry(0.5, 0.04, 0.5).toNonIndexed(); g.translate(DESK_X - 2.2 + i * 1.15, 0.03, BZ + 2.15); this.tint(g, i % 2 ? 0xb8924e : 0xefe4cc); plates.push(g); }
    const pg = mergeGeometries(plates, false); plates.forEach((g) => g.dispose());
    if (pg) { this.shellGeos.push(pg); const m = new THREE.Mesh(pg, mats.std({ vertexColors: true, roughness: 0.7 })); m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
  }

  private load() {
    try { const s = JSON.parse(localStorage.getItem('havocbay-salvage') ?? '{}'); this.best = Number(s.best) || 0; this.flips = Number(s.flips) || 0; } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-salvage', JSON.stringify({ best: this.best, flips: this.flips })); } catch { /* private mode */ }
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private remaining(): number { let n = 0; for (const s of this.slots) if (s.value === null) n++; return n; }
  private value(): number {
    if (!this.building) return 0;
    let v = BASE_VALUE;
    for (const s of this.slots) if (s.value !== null) v += s.value;
    if (this.remaining() === 0) v += COMPLETE_BONUS;
    return v;
  }
  private maxPossible(): number { return this.value() + 110 * this.remaining(); }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.building; }

  start(): boolean {
    if (this.disposed || this.building) return this.building;
    this.building = true;
    this.runGroup.visible = true;
    this.slots = SLOTS.map((name) => ({ name, value: null, tier: '' }));
    this.invested = 0;
    this.spawnWreck();
    this.refreshCrates();
    this.game.hud.toast('WRECK ON THE PAD', 'Buy a sealed crate - 20 dollars');
    this.play('bong_001.ogg');
    return true;
  }

  stop(): void { this.endBuild(); }

  cancel(): void { this.endBuild(); }

  private spawnWreck() {
    const sv = (this.game as any).spawnVehicle;
    if (typeof sv === 'function') {
      try {
        const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
        const v = sv.call(this.game, kind, new THREE.Vector3(CX, 0.9, BZ + 3), Math.PI / 2, COLORS[(Math.random() * COLORS.length) | 0]);
        if (v) { this.car = v; v.input.handbrake = true; return; }
      } catch { /* fall through to the shell */ }
    }
    this.buildShell();
  }

  private buildShell() {
    const g = new THREE.Group(); g.name = 'salvage-shell'; g.position.set(CX, 0.15, BZ + 3); g.rotation.y = Math.PI / 2;
    const body = new THREE.BoxGeometry(1.8, 0.55, 4.4);
    const cabin = new THREE.BoxGeometry(1.55, 0.5, 2.1); cabin.translate(0, 0.5, -0.3);
    const geo = mergeGeometries([body.toNonIndexed(), cabin], false);
    if (!geo) return;
    this.shellGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x9aa0a6, roughness: 0.6, metalness: 0.5 }));
    mesh.castShadow = false; g.add(mesh);
    const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.28, 12);
    this.shellGeos.push(wheelGeo);
    const wheelMat = mats.std({ color: 0x181818, roughness: 0.9 });
    for (const [wx, wz] of [[-0.85, 1.5], [0.85, 1.5], [-0.85, -1.5], [0.85, -1.5]]) {
      const w = new THREE.Mesh(wheelGeo, wheelMat);
      w.rotation.z = Math.PI / 2; w.position.set(wx, 0.36, wz); w.castShadow = false; g.add(w);
    }
    this.group.add(g);
    this.shell = g;
  }

  private drawCrate() {
    if (!this.building || this.remaining() === 0) return;
    if ((this.game as any).player?.cash !== undefined && this.game.player.cash < CRATE_COST) {
      this.game.hud.toast('NOT ENOUGH CASH', `${CRATE_COST} dollars needed`);
      return;
    }
    this.game.bus.emit('cash', { amount: -CRATE_COST, reason: 'salvage crate' });
    this.invested += CRATE_COST;
    const empty: number[] = [];
    for (let i = 0; i < this.slots.length; i++) if (this.slots[i].value === null) empty.push(i);
    const slot = this.slots[empty[(Math.random() * empty.length) | 0]];
    const r = Math.random();
    if (r < 0.35) { slot.tier = 'dud'; slot.value = (Math.random() * 13) | 0; }
    else if (r < 0.75) { slot.tier = 'ok'; slot.value = 25 + ((Math.random() * 21) | 0); }
    else { slot.tier = 'great'; slot.value = 60 + ((Math.random() * 51) | 0); }
    this.refreshCrates();
    const label = slot.tier === 'dud' ? 'DUD' : slot.tier === 'great' ? 'JACKPOT' : 'SOLID';
    this.game.hud.toast(`${label} - ${slot.name.toUpperCase()}`, `${slot.value} dollars - car worth ${this.value()} dollars`);
    this.play(slot.tier === 'great' ? 'bong_001.ogg' : 'click_001.ogg');
    if (this.remaining() === 0) this.game.hud.toast('BUILD COMPLETE', `Worth ${this.value()} dollars - sell it or take the risk?`);
  }

  private sell() {
    if (!this.building || this.remaining() === 4) return;
    const v = this.value();
    const rem = this.remaining();
    if (v > FLIP_GOAL) {
      this.game.bus.emit('cash', { amount: v, reason: 'salvage flip' });
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'salvage gig' });
      this.game.hud.toast('FLIPPED!', `${v} dollars + ${PAY.gig} dollars gig`);
      this.flips++;
      this.best = Math.max(this.best, v); this.save();
      this.game.bus.emit('mission', { kind: 'pass', id: 'salvage-roulette' });
    } else if (v <= 40) {
      this.game.bus.emit('cash', { amount: 10, reason: 'salvage scrap' });
      this.game.hud.toast('WORTHLESS', 'Scrap only - 10 dollars back');
      this.game.bus.emit('mission', { kind: 'fail', id: 'salvage-roulette' });
    } else {
      this.game.bus.emit('cash', { amount: v, reason: 'salvage sale' });
      this.game.hud.toast('SOLD', `${v} dollars - ${rem} blind part${rem === 1 ? '' : 's'} left`);
    }
    this.play('bong_001.ogg');
    this.endBuild();
  }

  private endBuild() {
    if (!this.building) return;
    this.building = false;
    this.runGroup.visible = false;
    if (this.car) {
      const c = this.car; this.car = null;
      if (!(c as any).destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* already gone */ } }
    }
    if (this.shell) { this.group.remove(this.shell); this.shell = null; }
    this.setHud('');
  }

  private refreshCrates() {
    if (!this.crates) return;
    const n = this.building ? this.remaining() : 4;
    this.crates.count = n;
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(DESK_X - 2.2 + i * 1.15, 0.55, BZ + 1.2);
      this.crates.setMatrixAt(i, _m);
      this.crates.setColorAt(i, _c.setHex(i % 2 ? 0xb07a1e : 0x8a6a40));
    }
  }

  private play(file: string) {
    (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: 0.5, position: new THREE.Vector3(CX, 1, BZ) });
  }

  update(dt: number) {
    void dt;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - BZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.pointer) this.pointer.rotation.z = Math.sin(this.game.time * 1.7) * 0.35;
    const open = this.isOpen();
    if (open) this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const atDesk = onFoot && (p.x - DESK_X) ** 2 + (p.z - DESK_Z) ** 2 < 36;
    if (atDesk && open) {
      const offer = (this.game as any).interact?.offer;
      if (typeof offer === 'function') {
        if (!this.building) {
          offer({ id: 'salvage-start', x: DESK_X, y: 1, z: DESK_Z, r: 5, priority: 3, label: 'Start a salvage build (free wreck)', act: () => this.start() });
          this.setHud('SALVAGE DRAW - free wreck, sealed crates 20 dollars');
        } else {
          if (this.remaining() > 0) {
            offer({ id: 'salvage-draw', x: DESK_X, y: 1, z: DESK_Z, r: 5, priority: 3, label: `Buy sealed crate - ${CRATE_COST} dollars (${this.remaining()} blind left)`, act: () => this.drawCrate() });
          }
          if (this.remaining() < 4) {
            offer({ id: 'salvage-sell', x: DESK_X, y: 1, z: DESK_Z, r: 5, priority: 4, label: `Sell car - ${this.value()} dollars${this.value() > FLIP_GOAL ? ` + ${PAY.gig} gig` : ''}`, act: () => this.sell() });
            offer({ id: 'salvage-scrap', x: DESK_X, y: 1, z: DESK_Z, r: 5, priority: 1, label: 'Scrap the build', act: () => this.endBuild() });
          }
          this.setHud(`SALVAGE ${this.value()} dollars / max ${this.maxPossible()} - ${this.remaining()} blind left`);
        }
      }
    } else if (this.building) {
      this.setHud(`SALVAGE ${this.value()} dollars / max ${this.maxPossible()} - ${this.remaining()} blind left`);
    } else {
      this.setHud('');
    }
  }

  debug() {
    return {
      active: this.building, visible: this.group.visible,
      value: this.building ? this.value() : 0, maxPossible: this.building ? this.maxPossible() : 0,
      draws: this.building ? 4 - this.remaining() : 0, remaining: this.remaining(),
      invested: this.invested, flips: this.flips, best: this.best, open: this.isOpen(),
    };
  }

  dispose() {
    this.disposed = true;
    this.endBuild();
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.ring.remove();
    this.crates?.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.shellGeos) g.dispose();
    this.shellGeos.length = 0;
    delete (this.game as any).salvageRoulette;
  }
}
