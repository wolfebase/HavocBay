/**
 * S2732 - Shipyard Fittings Heist: the hull is the vault.
 * A half-hulled boat frame rests on blocks in a fenced yard at (-459, 552),
 * under a gantry over the fittings shed. Night job, 20:00-03:00, on foot:
 * lift 6 brass fittings in 60 seconds for PAY.petty each (+25% while
 * wanted) and PAY.heist for all 6. The fittings are not taken in order:
 * each lift unweights one side of the hull, so the hull creaks and tilts
 * toward the heavy side. Lift a fitting, then balance it with one from
 * the opposite side - three from the same side and the hull slips (1 Hz
 * sway check, only while a run is live). Two fitters walk the yard, a
 * work lamp travels the gantry, and a yard van stands by the shed.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { BeltGround } from '../world/BeltGround';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -459, CZ = 552;
const NEAR = 350;
const DURATION = 60;
const HOLD = 1.0;
interface FittingDef { x: number; z: number; sx: number; sz: number; label: string }
const FITTINGS: FittingDef[] = [
  { x: -449, z: 555.2, sx: 1, sz: 1, label: 'fore starboard valve' },
  { x: -449, z: 548.8, sx: 1, sz: -1, label: 'fore port hinge' },
  { x: -459, z: 555.2, sx: 0, sz: 1, label: 'mid starboard collar' },
  { x: -459, z: 548.8, sx: 0, sz: -1, label: 'mid port wheel' },
  { x: -469, z: 555.2, sx: -1, sz: 1, label: 'aft starboard ring' },
  { x: -469, z: 548.8, sx: -1, sz: -1, label: 'aft port shaft' },
];
const FITTER_LOOPS: { x: number; z: number }[][] = [
  [{ x: -464, z: 575 }, { x: -454, z: 575 }, { x: -454, z: 581 }, { x: -464, z: 581 }],
  [{ x: -470, z: 545 }, { x: -448, z: 545 }, { x: -448, z: 541 }, { x: -470, z: 541 }],
];

export class ShipyardFittingsHeist implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  static spot = [-456, 2, 503.5, -459, 2, 553];
  private belt: BeltGround | null = null;
  private group = new THREE.Group();
  private hull = new THREE.Group();
  private lamp: THREE.Group;
  private lampMat = mats.unique({ color: 0x222222, emissive: 0xffd98a, emissiveIntensity: 2.2, roughness: 0.4 });
  private fittings: THREE.Mesh[] = [];
  private rings: InstHandle[] = [];
  private taken: boolean[] = [false, false, false, false, false, false];
  private fitters: { model: CharacterModel | null; wp: number; loop: { x: number; z: number }[] }[] = [];
  private cars: Vehicle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffc93d', size: 10 };
  private active = false;
  private lifts = 0;
  private endsAt = 0;
  private nextAt = 0;
  private swayAcc = 0;
  private lastBand = 0;
  private tiltX = 0;
  private tiltZ = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).shipyardFittingsHeist = this;
    this.group.name = 'shipyard-fittings-heist';
    this.hull.name = 'shipyard-hull';
    this.hull.position.set(CX, 0.1, CZ);
    this.group.add(this.hull);
    game.gfx.scene.add(this.group);
    this.buildYard();
    this.buildHull();
    this.buildFittings();
    this.buildFitters();
    this.spawnVan();
    this.lamp = new THREE.Group();
    this.lamp.name = 'shipyard-work-lamp';
    const trolley = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.5, 1.1), mats.std({ color: 0x6a4a30, roughness: 0.7, metalness: 0.4 }));
    trolley.castShadow = false;
    const head = new THREE.Mesh(new THREE.ConeGeometry(0.45, 0.6, 10), this.lampMat);
    head.position.y = -0.55;
    this.lamp.add(trolley, head);
    this.lamp.position.set(CX, 7.0, 583);
    this.group.add(this.lamp);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'shipyardfittings', name: 'SHIPYARD', glyph: 'S', bg: '#7a3c22',
        rows: () => [
          { t: 'Fittings Heist', s: this.active ? `${this.lifts}/6 lifted - ${Math.max(0, Math.ceil(this.endsAt - this.game.time))}s left` : `Night yard 20:00-03:00 at -459, 552`, c: '#ffc93d' },
          { t: this.active ? 'Heist live' : 'Start the heist', s: this.active ? `6 fittings, finish ${PAY.heist} dollars` : `6 fittings, each ${PAY.petty} dollars`, act: () => this.start() },
        ],
      });
    }
    this.belt = new BeltGround(this.game.gfx.scene, { name: 'SHIPYARD', x0: -491, x1: -427, z0: 507, z1: 598, hole: [-486, -432, 512, 592], gate: ['n', -459], path: [[-459, 505.6]], floor: 'gravel', edge: 'fence', trees: [[-495, 596], [-495, 553], [-488, 602]], tree: 'bush' });
    this.buildBell();
  }

  private buildBell() {
    const x = -459, z = 507;
    let gy = 0;
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) gy = y; } catch { /* flat fallback */ }
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, px: number, py: number, pz: number, hex: number) => {
      const n = g.toNonIndexed(); n.deleteAttribute('uv');
      const c = new THREE.Color(hex); const a = new Float32Array(n.getAttribute('position').count * 3);
      for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
      n.setAttribute('color', new THREE.BufferAttribute(a, 3));
      n.translate(px, py, pz); parts.push(n);
    };
    add(new THREE.CylinderGeometry(0.16, 0.3, 0.4, 12), x, gy + 2.85, z, 0xc9a227);
    add(new THREE.SphereGeometry(0.09, 8, 6), x, gy + 3.06, z, 0xd9b93a);
    add(new THREE.SphereGeometry(0.08, 8, 6), x, gy + 2.62, z, 0x6a4a1a);
    add(new THREE.BoxGeometry(0.1, 0.1, 0.1), x, gy + 3.12, z, 0x6b4a33);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.name = 'shipyard-entrance-bell'; mesh.userData.noBatch = true;
      this.group.add(mesh);
    }
  }

  busy() { return this.active; }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 20 || h < 3;
  }

  private box(list: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, rx = 0, ry = 0, rz = 0) {
    const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
    if (rx) g.rotateX(rx);
    if (ry) g.rotateY(ry);
    if (rz) g.rotateZ(rz);
    g.translate(x, y, z);
    list.push(g);
  }

  private flush(list: THREE.BufferGeometry[], mat: THREE.Material, parent: THREE.Object3D) {
    if (!list.length) return;
    const geo = mergeGeometries(list, false);
    list.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    parent.add(mesh);
  }

  private buildYard() {
    const steel: THREE.BufferGeometry[] = [];
    const wood: THREE.BufferGeometry[] = [];
    const rust: THREE.BufferGeometry[] = [];
    for (let x = -486; x <= -432; x += 6.75) {
      this.box(steel, x, 1.1, 510, 0.16, 2.2, 0.16);
      this.box(steel, x, 1.1, 594, 0.16, 2.2, 0.16);
    }
    for (let z = 510; z <= 594; z += 8.4) {
      this.box(steel, -486, 1.1, z, 0.16, 2.2, 0.16);
      this.box(steel, -432, 1.1, z, 0.16, 2.2, 0.16);
    }
    this.box(steel, -459, 1.85, 510, 54, 0.14, 0.14);
    this.box(steel, -459, 1.15, 510, 54, 0.14, 0.14);
    this.box(steel, -459, 1.85, 594, 54, 0.14, 0.14);
    this.box(steel, -459, 1.15, 594, 54, 0.14, 0.14);
    this.box(steel, -486, 1.85, 552, 0.14, 0.14, 84);
    this.box(steel, -486, 1.15, 552, 0.14, 0.14, 84);
    this.box(steel, -432, 1.85, 552, 0.14, 0.14, 84);
    this.box(steel, -432, 1.15, 552, 0.14, 0.14, 84);
    // Fittings shed: walls, roof and a door gap on the hull side.
    this.box(wood, -459, 1.6, 578.2, 18, 3.2, 0.2);
    this.box(wood, -468.8, 1.6, 584, 0.2, 3.2, 11.6);
    this.box(wood, -449.2, 1.6, 584, 0.2, 3.2, 11.6);
    this.box(wood, -459, 1.6, 589.8, 18, 3.2, 0.2);
    this.box(wood, -459, 3.4, 584, 19.2, 0.25, 13.2, 0, 0, 0.03);
    this.box(rust, -455, 1.0, 578.1, 1.2, 2.0, 0.15);
    this.box(rust, -463, 1.0, 578.1, 1.2, 2.0, 0.15);
    this.box(steel, -459, 0.06, 552, 54, 0.12, 80);
    for (let i = 0; i < 5; i++) this.box(steel, -479, 0.15 + i * 0.3, 518, 4.5, 0.28, 3, 0, 0.05 * i);
    for (let i = 0; i < 4; i++) this.box(steel, -439, 0.15 + i * 0.3, 586, 4, 0.28, 2.6, 0, -0.04 * i);
    this.flush(steel, mats.std({ color: 0x5a6068, roughness: 0.7, metalness: 0.5 }), this.group);
    this.flush(wood, mats.std({ color: 0x8a5a30, roughness: 0.85 }), this.group);
    this.flush(rust, mats.std({ color: 0x8a4a30, roughness: 0.75, metalness: 0.3 }), this.group);
    props.add(this.group, 'gantry', { x: CX, z: 583, text: 'FITTINGS', color: 0xb85c2e });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: 577.9, rotY: Math.PI, text: 'SHIPYARD', color: 0xd97a3a });
    props.add(this.group, 'floodlight', { x: -467, z: 576, rotY: Math.PI, color: 0xf0b01c });
    props.add(this.group, 'barrels', { x: -471.5, z: 578, rotY: 0.3, color: 0x8a4a30 });
    props.add(this.group, 'crates', { x: -446.5, z: 576, rotY: -0.25 });
    props.add(this.group, 'lamp', { x: -478, z: 538 });
    props.add(this.group, 'cones', { x: -442, z: 564, rotY: 0.4 });
  }

  private buildHull() {
    const steel: THREE.BufferGeometry[] = [];
    const rust: THREE.BufferGeometry[] = [];
    const wood: THREE.BufferGeometry[] = [];
    // Keel, stringers and deck beams along the hull axis (x).
    this.box(steel, 0, 0.45, 0, 24, 0.6, 0.7);
    this.box(steel, 0, 2.3, -3.3, 24, 0.25, 0.25);
    this.box(steel, 0, 2.3, 3.3, 24, 0.25, 0.25);
    this.box(steel, 12, 1.8, 0, 0.3, 3.6, 0.3, 0, 0, -0.35);
    // Ribs: two uprights, two diagonals and a top beam per frame.
    for (const rx of [-11, -7.5, -4, -0.5, 3, 6.5, 10]) {
      this.box(steel, rx, 1.3, -3.3, 0.22, 2.6, 0.22);
      this.box(steel, rx, 1.3, 3.3, 0.22, 2.6, 0.22);
      this.box(steel, rx, 2.9, -2.2, 0.22, 1.7, 0.22, 0.6);
      this.box(steel, rx, 2.9, 2.2, 0.22, 1.7, 0.22, -0.6);
      this.box(steel, rx, 3.55, 0, 0.22, 0.22, 6.8);
      this.box(steel, rx, 1.2, 0, 0.22, 0.18, 6.6);
    }
    // Half plating: port side full, starboard side in two patches.
    this.box(rust, -2, 1.9, -3.55, 22, 1.7, 0.14, 0.1);
    this.box(rust, -8, 1.9, 3.55, 9, 1.7, 0.14, -0.1);
    this.box(rust, 7.5, 1.9, 3.55, 8, 1.7, 0.14, -0.1);
    // Keel blocks under the hull (static, in the yard group).
    for (const x of [-474, -469, -464, -459, -454, -449, -444]) {
      this.box(wood, x, 0.35, CZ, 2.2, 0.7, 1.0, 0, 0.15);
      this.box(wood, x, 0.75, CZ, 2.2, 0.12, 1.0, 0, 0.15);
    }
    this.flush(steel, mats.std({ color: 0x6a7078, roughness: 0.6, metalness: 0.55 }), this.hull);
    this.flush(rust, mats.std({ color: 0x9a5636, roughness: 0.75, metalness: 0.3 }), this.hull);
    this.flush(wood, mats.std({ color: 0x8a5a30, roughness: 0.85 }), this.group);
  }

  private buildFittings() {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(1.1, 0.9, 0.7).toNonIndexed();
    const knob = new THREE.CylinderGeometry(0.28, 0.28, 0.35, 10).toNonIndexed();
    knob.translate(0, 0.62, 0);
    parts.push(body, knob);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const brass = mats.std({ color: 0xc9a227, roughness: 0.35, metalness: 0.85 });
    for (const f of FITTINGS) {
      const mesh = new THREE.Mesh(geo, brass);
      mesh.position.set(f.x - CX, 3.9, f.z - CZ);
      mesh.rotation.y = f.x < CX ? 0.3 : -0.3;
      mesh.castShadow = false;
      this.hull.add(mesh);
      this.fittings.push(mesh);
      this.rings.push(inst.add('ring', { x: f.x, y: 0.06, z: f.z, scale: 2.2, color: 0xffc93d, owner: this.group, visible: false }));
    }
  }

  private buildFitters() {
    FITTER_LOOPS.forEach((loop, i) => {
      let model: CharacterModel | null = null;
      try {
        model = new CharacterModel(i ? MODELS.woman : MODELS.man);
        model.applyLook(randomLook('worker', i === 1, () => 0.4 + i * 0.2));
        model.object.position.set(loop[0].x, 0, loop[0].z);
        model.whenReady.then(() => { if (!this.disposed) model!.play('walk', 0); }).catch(() => {});
        this.group.add(model.object);
      } catch { model = null; }
      this.fitters.push({ model, wp: 1, loop });
    });
  }

  private spawnVan() {
    try {
      const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(-446, 0.9, 574), Math.PI / 2, 0x8a4a30);
      v.input.handbrake = true;
      this.cars.push(v);
    } catch { /* yard van is dressing only */ }
  }

  private imbalance(): { ix: number; iz: number; mag: number } {
    let ix = 0, iz = 0;
    for (let i = 0; i < FITTINGS.length; i++) if (!this.taken[i]) { ix += FITTINGS[i].sx; iz += FITTINGS[i].sz; }
    return { ix, iz, mag: Math.hypot(ix, iz) };
  }

  private start() {
    if (this.disposed || this.active) return;
    if (!this.open()) { this.game.bus.emit('toast', { big: 'YARD QUIET', small: 'The fittings heist runs 20:00-03:00' }); return; }
    if (this.game.time < this.nextAt) { this.game.bus.emit('toast', { big: 'YARD', small: 'The yard resets in a moment' }); return; }
    this.active = true;
    this.lifts = 0;
    this.endsAt = this.game.time + DURATION;
    this.swayAcc = 0;
    this.lastBand = 0;
    this.taken.fill(false);
    for (let i = 0; i < this.fittings.length; i++) {
      this.fittings[i].visible = true;
      this.rings[i].setVisible(true);
    }
    this.game.bus.emit('crime', { kind: 'shipyard-fittings-heist', heat: 40, position: this.game.player.position.clone() });
    this.game.bus.emit('mission', { kind: 'start', id: 'shipyard-fittings-heist', text: 'Lift 6 fittings in 60 seconds - balance the hull, three from one side sinks it' });
    this.game.bus.emit('toast', { big: 'FITTINGS HEIST LIVE', small: `60 seconds - lift and balance, finish pays ${PAY.heist} dollars` });
    this.playSound();
  }

  private lift(i: number) {
    if (!this.active || this.taken[i]) return;
    this.taken[i] = true;
    this.lifts++;
    this.fittings[i].visible = false;
    this.rings[i].setVisible(false);
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'shipyard brass fitting' });
    this.game.wanted.addHeat(12);
    const p = this.game.player.position;
    for (const f of this.fitters) {
      if (f.model && (p.x - f.model.object.position.x) ** 2 + (p.z - f.model.object.position.z) ** 2 < 25) {
        this.game.wanted.addHeat(25);
        this.game.bus.emit('toast', { big: 'FITTER SAW YOU', small: 'A fitter clocked the lift - +25 heat' });
        break;
      }
    }
    const ib = this.imbalance();
    this.game.bus.emit('toast', { big: `FITTING ${this.lifts}/6 LIFTED`, small: `+${pay} dollars - ${FITTINGS[i].label}${ib.mag >= 2 ? ' - HULL CREAKING, BALANCE IT' : ''}` });
    this.playSound();
    if (this.lifts >= FITTINGS.length) this.finish(true);
  }

  private finish(won: boolean) {
    if (!this.active) return;
    this.active = false;
    this.nextAt = this.game.time + 20;
    for (const r of this.rings) r.setVisible(false);
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'shipyard fittings heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'shipyard-fittings-heist' });
      this.game.bus.emit('toast', { big: 'HULL LEVEL - BRASS BANKED', small: `All 6 fittings - bonus +${PAY.heist} dollars` });
      this.playSound();
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'shipyard-fittings-heist' });
      this.game.bus.emit('toast', { big: 'HULL SLIPPED', small: `Only ${this.lifts} of 6 fittings lifted` });
    }
  }

  private playSound() {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private stepFitters(dt: number) {
    for (const f of this.fitters) {
      if (!f.model) continue;
      const o = f.model.object;
      const wp = f.loop[f.wp % f.loop.length];
      const dx = wp.x - o.position.x, dz = wp.z - o.position.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > 1.2) {
        const d = Math.sqrt(d2);
        o.position.x += (dx / d) * dt * 1.6;
        o.position.z += (dz / d) * dt * 1.6;
        o.rotation.y = Math.atan2(dx, dz);
        try { f.model.locomote(1.6); } catch { /* clip warming up */ }
      } else f.wp++;
      try { f.model.update(dt); } catch { /* not ready yet */ }
    }
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    // Work lamp travels the gantry beam, always (pure dressing).
    this.lamp.position.x = CX + Math.sin(this.game.time * 0.45) * 13;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    this.stepFitters(d);
    if (!this.active) {
      this.setHud(this.open() ? '' : 'SHIPYARD FITTINGS - heist runs 20:00-03:00');
      if (this.open() && onFoot && this.game.time >= this.nextAt && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'shipyard-fittings-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: `Steal the brass - 6 fittings, finish ${PAY.heist} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    if (this.game.time >= this.endsAt) { this.finish(false); return; }
    // 1 Hz sway check, only while a run is live.
    this.swayAcc += d;
    if (this.swayAcc >= 1) {
      this.swayAcc = 0;
      const ib = this.imbalance();
      if (ib.mag >= 3) {
        this.game.bus.emit('toast', { big: 'TOO HEAVY ONE SIDE', small: 'The hull slipped off its blocks' });
        this.finish(false);
        return;
      }
      const band = ib.mag >= 2 ? 2 : ib.mag >= 1 ? 1 : 0;
      if (band > this.lastBand) {
        this.game.bus.emit('toast', { big: band >= 2 ? 'HULL CREAKING' : 'HULL TILTING', small: band >= 2 ? 'Balance it: lift the opposite side next' : 'The hull is leaning - lift the other side' });
        this.playSound();
      }
      this.lastBand = band;
    }
    // Hull tilt follows the remaining weight (smooth, no allocation).
    const ib = this.imbalance();
    const sway = Math.sin(this.game.time * 1.7) * 0.35;
    this.tiltZ += (-ib.iz * 0.055 + sway * 0.01 - this.tiltZ) * Math.min(1, d * 4);
    this.tiltX += (ib.ix * 0.055 - this.tiltX) * Math.min(1, d * 4);
    this.hull.rotation.z = this.tiltZ;
    this.hull.rotation.x = this.tiltX;
    const left = Math.ceil(this.endsAt - this.game.time);
    const state = ib.mag >= 2 ? 'HULL CREAKING - BALANCE IT' : ib.mag >= 1 ? 'HULL TILTING' : 'HULL LEVEL';
    this.setHud(`FITTINGS ${this.lifts}/6 - ${left}s - ${state}`);
    // Blip + offer on the nearest remaining fitting.
    let best = -1, bestD = Infinity;
    for (let i = 0; i < FITTINGS.length; i++) {
      if (this.taken[i]) continue;
      const dd = (p.x - FITTINGS[i].x) ** 2 + (p.z - FITTINGS[i].z) ** 2;
      if (dd < bestD) { bestD = dd; best = i; }
    }
    if (best >= 0) {
      this.blip.x = FITTINGS[best].x; this.blip.z = FITTINGS[best].z;
      this.game.frameBlips.push(this.blip);
      if (onFoot && bestD < 12.25) {
        const wanted = this.game.wanted.level > 0;
        (this.game as any).interact?.offer({
          id: `shipyard-fitting-${best}`, x: FITTINGS[best].x, y: 1, z: FITTINGS[best].z, r: 3.5, priority: 5, hold: HOLD,
          label: `Unbolt ${FITTINGS[best].label} - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
          act: () => this.lift(best),
        });
      }
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.open(),
      lifts: this.lifts, fittings: FITTINGS.length,
      imbalance: this.active ? this.imbalance().mag : 0,
      left: this.active ? Math.max(0, Math.ceil(this.endsAt - this.game.time)) : 0,
    };
  }

  dispose() {
    this.belt?.dispose(); this.belt = null;
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.hud = null;
    for (const r of this.rings) r.remove();
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
    this.cars.length = 0;
    for (const f of this.fitters) if (f.model?.object.parent) f.model.object.parent.remove(f.model.object);
    this.game.gfx.scene.remove(this.group);
    this.lampMat.dispose();
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && (m.parent === this.group || m.parent === this.hull || m.parent === this.lamp)) m.geometry?.dispose();
    });
    delete (this.game as any).shipyardFittingsHeist;
  }
}
