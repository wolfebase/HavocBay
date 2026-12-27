/**
 * S4220 Ferry Deck Smuggler - the silence rebuild.
 * The fun is: the silence is the smuggle. The ferry horn blasts for 2.5 s,
 * then falls silent for 3.5 s. A case only moves on the quiet: tap while
 * silent for a clean move (+PAY.petty), tap on a blast and you lose 10 s
 * and 15 heat. Six clean moves in 150 s bank PAY.job. One merged teal deck
 * front (facade, deck rail, horn post, case rail), one SMUGGLER neon, one
 * front lamp on a single unique emissive material, one parked car.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -630, CZ = 80;
const DECK_Y = 0.4;
const FRONT_Z = 73.2;               // teal facade, facing -z (the show camera at z 65)
const RAIL_Z = 75.8;                // case rail, cases slide along it
const RAIL_X0 = -640, RAIL_DX = 2.4; // 6 case slots: -640 .. -628
const NEAR = 300;
const RUN_LEN = 150, GOAL = 6;
const BLAST = 2.5, SILENT = 3.5, CYCLE = BLAST + SILENT;
const RUST = 0x8a4630, TEAL = 0x1f8f8f, SODIUM = 0xffb347, STEEL = 0x8a8f96;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz);
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv');
  return tint(n, hex);
}

export class FerryDeckSmuggler implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private cases: InstBatch | null = null;
  private ring: InstHandle | null = null;
  private lampMat = mats.unique({ color: 0x111111, emissive: 0x2ee6c8, emissiveIntensity: 1 });
  private lamp: THREE.Mesh | null = null;
  private car: Vehicle | null = null;
  private hornT = 0;                 // always cycling, so the place lives at rest
  private wasBlast = false;
  private running = false;
  private timeLeft = 0;
  private moves = 0;
  private caseDirty = true;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2ee6c8', size: 8 };

  constructor(private game: Game) {
    (game as any).ferryDeckSmuggler = this;
    this.group.name = 'ferry-deck-smuggler';
    this.group.add(this.dyn);
    game.gfx.scene.add(this.group);
    this.build();
    this.cases = inst.batch(prop('crateUnit'), GOAL, { owner: this.group, base: new THREE.Matrix4().makeScale(0.9, 0.9, 0.9) });
    for (let i = 0; i < GOAL; i++) this.cases.setColorAt(i, _c.setHex(i % 2 ? RUST : TEAL));
    this.cases.visible = false;
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0x2ee6c8, owner: this.group });
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    // Exactly six PropKit props: neon, lamp, floodlight, crates, cones, barrier.
    props.add(this.group, 'neon', { x: -632.5, y: 2.6, z: FRONT_Z - 0.4, rotY: Math.PI, scale: 2.2, text: 'SMUGGLER', color: 0x2ee6c8 });
    props.add(this.group, 'lamp', { x: -644, z: 74.6 });
    props.add(this.group, 'floodlight', { x: -620.6, z: 74.6, rotY: Math.PI, color: SODIUM });
    props.add(this.group, 'crates', { x: -643, z: 86 });
    props.add(this.group, 'cones', { x: -630, z: 87.2 });
    props.add(this.group, 'barrier', { x: -624, z: 87.4, rotY: Math.PI / 2 });

    // One merged mesh: deck slab, teal front, side returns, deck rail, horn post, case rail, mast.
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(26, 0.4, 14), 0x6e6258, -632.5, 0.2, CZ));            // quay deck
    parts.push(part(new THREE.BoxGeometry(24, 3.4, 0.7), TEAL, -632.5, DECK_Y + 1.7, FRONT_Z)); // teal deck front
    parts.push(part(new THREE.BoxGeometry(24.6, 0.3, 1.2), RUST, -632.5, DECK_Y + 3.55, FRONT_Z)); // roof strip
    parts.push(part(new THREE.BoxGeometry(24, 0.28, 0.85), SODIUM, -632.5, DECK_Y + 1.05, FRONT_Z - 0.1)); // trim
    parts.push(part(new THREE.BoxGeometry(0.6, 3.4, 14), RUST, -645.2, DECK_Y + 1.7, CZ));      // west return
    parts.push(part(new THREE.BoxGeometry(0.6, 3.4, 14), TEAL, -619.8, DECK_Y + 1.7, CZ));      // east return
    parts.push(part(new THREE.BoxGeometry(6, 2.2, 5), 0xd8d3c8, -639, DECK_Y + 1.1, 84));        // wheelhouse block
    parts.push(part(new THREE.BoxGeometry(6.4, 0.25, 5.4), RUST, -639, DECK_Y + 2.35, 84));     // wheelhouse roof
    for (let i = 0; i <= 8; i++) {                                                             // deck rail, north edge
      const x = -644 + i * 3.4;
      parts.push(part(new THREE.BoxGeometry(0.12, 1.05, 0.12), STEEL, x, DECK_Y + 0.55, CZ + 6.8));
    }
    parts.push(part(new THREE.BoxGeometry(27.4, 0.12, 0.12), STEEL, -632.5, DECK_Y + 1.1, CZ + 6.8));
    parts.push(part(new THREE.BoxGeometry(27.4, 0.1, 0.1), STEEL, -632.5, DECK_Y + 0.55, CZ + 6.8));
    for (let i = 0; i <= 5; i++) {                                                             // case rail posts
      const x = RAIL_X0 + i * 2.8;
      parts.push(part(new THREE.BoxGeometry(0.12, 0.95, 0.12), STEEL, x, DECK_Y + 0.48, RAIL_Z));
    }
    parts.push(part(new THREE.BoxGeometry(14.4, 0.12, 0.12), SODIUM, -632, DECK_Y + 0.95, RAIL_Z)); // case rail top
    parts.push(part(new THREE.BoxGeometry(14.4, 0.1, 0.1), STEEL, -632, DECK_Y + 0.45, RAIL_Z));    // case rail mid
    parts.push(part(new THREE.BoxGeometry(0.35, 3.4, 0.35), RUST, -621.4, DECK_Y + 1.7, 74.4));    // horn post
    parts.push(part(new THREE.CylinderGeometry(0.08, 0.3, 0.7, 8), SODIUM, -621.4, DECK_Y + 3.75, 74.4, Math.PI / 2)); // horn, facing -z
    parts.push(part(new THREE.CylinderGeometry(0.1, 0.1, 5.2, 6), 0x9aa3ab, -626, DECK_Y + 2.6, 85)); // mast
    parts.push(part(new THREE.BoxGeometry(0.5, 0.5, 0.5), SODIUM, -626, DECK_Y + 5.3, 85));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    // Front lamp on the horn post: the only moving light, one unique emissive material.
    const lampGeo = new THREE.SphereGeometry(0.24, 10, 8);
    this.geos.push(lampGeo);
    this.lamp = new THREE.Mesh(lampGeo, this.lampMat);
    this.lamp.position.set(-621.4, DECK_Y + 4.15, 74.4);
    this.dyn.add(this.lamp);
  }

  private spawnCar() {
    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(-621, 0.9, 80), Math.PI, 0x1f8f8f);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private silent(): boolean { return (this.hornT % CYCLE) >= BLAST; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.running || this.disposed) return;
    this.running = true; this.timeLeft = RUN_LEN; this.moves = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'ferry-deck-smuggler', text: 'Silence run: 6 clean moves, only while the horn is silent' });
    this.game.hud.toast('SILENCE RUN', 'Move only while the horn is silent');
    this.caseDirty = true;
  }

  private endRun(ok: boolean, why: string) {
    if (!this.running) return;
    this.running = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'ferry-deck-smuggler' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'ferry deck silence run' });
      this.game.hud.toast('RUN BANKED!', `+${PAY.job} dollars`);
    } else this.game.hud.toast('RUN LOST', why);
    this.setHud('');
    this.caseDirty = true;
  }

  stop() { this.endRun(false, 'Called off'); }

  private moveCase() {
    if (!this.running || this.disposed) return;
    if (!this.silent()) {                                     // blast move: -10 s, +15 heat, no move
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try { this.game.wanted.addHeat(15); } catch { /* wanted optional */ }
      this.game.bus.emit('crime', { kind: 'ferry-horn-blast-move', heat: 15, position: this.game.player.position.clone() });
      this.game.hud.toast('ON THE BLAST!', '-10 seconds, +15 heat');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: _v.set(CX, 1, CZ) });
      if (this.timeLeft <= 0) this.endRun(false, 'The horn never stopped');
      return;
    }
    this.moves++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'quiet case move' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: _v.set(CX, 1, CZ) });
    if (this.moves >= GOAL) { this.endRun(true, ''); return; }
    this.game.hud.toast('QUIET MOVE!', `${this.moves} of ${GOAL} - +${PAY.petty} dollars`);
    this.caseDirty = true;
  }

  private applyCases() {
    if (!this.cases || !this.caseDirty) return;
    this.caseDirty = false;
    const shown = this.running ? this.moves : 0;
    for (let i = 0; i < GOAL; i++) {
      if (i < shown) _m.makeTranslation(RAIL_X0 + i * RAIL_DX, DECK_Y + 0.45, RAIL_Z);
      else _m.makeTranslation(-999, -999, -999);
      this.cases.setMatrixAt(i, _m);
    }
    this.cases.visible = this.running;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.hornT += d;
    const blast = !this.silent();
    if (blast && !this.wasBlast) {
      (this.game as any).audio?.play('/assets/audio/kenney-digital-audio/lowThreeTone.ogg', { volume: 0.35, position: _v.set(-621.4, 3, 74.4) });
    }
    this.wasBlast = blast;
    // One moving thing: the front lamp screams red on a blast, breathes teal in the silence.
    this.lampMat.emissive.setHex(blast ? 0xff4433 : 0x2ee6c8);
    this.lampMat.emissiveIntensity = blast ? 2.2 + Math.sin(this.hornT * 18) * 0.6 : 0.8 + Math.sin(this.hornT * 2) * 0.3;
    if (this.car && this.car.destroyed) this.car = null;
    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.endRun(false, 'The deck closed'); }
    }
    this.applyCases();
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const nearStart = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (this.running) {
      this.setHud(`${blast ? 'HORN BLAST - WAIT' : 'SILENT - MOVE!'}  ${this.moves}/${GOAL} - ${Math.max(0, Math.ceil(this.timeLeft))}s`);
    } else {
      this.setHud(nearStart ? `Silence run: ${PAY.petty} a case, ${PAY.job} for 6 clean` : '');
    }
    if (this.game.player.vehicle || this.game.dead) return;
    const interact = (this.game as any).interact;
    if (!interact || typeof interact.offer !== 'function') return;
    if (!this.running) {
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 16) {
        interact.offer({ id: 'ferry-smuggler-start', x: CX, y: 1, z: CZ, r: 4, priority: 3, label: `Start silence run - ${PAY.petty} a case, ${PAY.job} for 6 clean`, act: () => this.start() });
      }
    } else if ((p.x + 632) ** 2 + (p.z - RAIL_Z) ** 2 < 16) {
      interact.offer({ id: 'ferry-smuggler-move', x: -632, y: 1, z: RAIL_Z, r: 4, priority: 3, label: blast ? `Move case ${this.moves + 1}/${GOAL} - HORN BLASTING!` : `Move case ${this.moves + 1}/${GOAL} - horn silent`, act: () => this.moveCase() });
    }
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, silent: this.silent(), moves: this.moves, goal: GOAL, timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.cases?.dispose();
    this.cases = null;
    this.ring?.remove();
    this.ring = null;
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).ferryDeckSmuggler;
  }
}
