import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import { BeltGround } from '../world/BeltGround';

const CX = 545, CZ = 300; // orchard flat centre (anchor)
const PRESS_X = 557, PRESS_Z = 300; // press station, 12 m off the track
const NEAR = 300;
const ROUND_S = 300;
const NEED = 4;
const PENALTY_S = 10;
const OPEN_S = 14, CYCLE_S = 24; // press window: 14 s open, then 10 s closed
const PICK_R = 3.2;

interface Tree { x: number; z: number; high: boolean; climbT: number; cool: number; fruit: boolean; canopyY: number }

const TREES: { x: number; z: number; high: boolean }[] = [
  { x: 535, z: 292, high: false }, { x: 535, z: 308, high: true },
  { x: 545, z: 286, high: false }, { x: 545, z: 314, high: true },
  { x: 553, z: 292, high: true }, { x: 553, z: 308, high: false },
  { x: 562, z: 294, high: false }, { x: 562, z: 306, high: true },
];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
function vc(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flatVc = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

export class OrchardLadderPress implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  static spot = [514, 2, 303, 547, 2, 300];
  private belt: BeltGround | null = null;
  private idea: THREE.Mesh | null = null;
  private group = new THREE.Group();
  private disposed = false;
  private groundY = 0;
  private trees: Tree[] = [];
  private canopy: InstBatch | null = null;
  private fruit: InstBatch | null = null;
  private ring: ReturnType<typeof inst.add> | null = null;
  private pressLight: THREE.Mesh | null = null;
  private pressMat: THREE.MeshStandardMaterial | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private blip: Blip = { x: PRESS_X, z: PRESS_Z, color: '#ff9f2e', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private running = false;
  private left = 0;
  private pressed = 0;
  private crates = 0;
  private windowOpen = true;
  private winAcc = 0;
  private climbIdx = -1;
  private climbProg = 0;
  private pedsNear = 0;
  private parked: unknown = null;

  constructor(private game: Game) {
    (game as any).orchardLadderPress = this;
    this.group.name = 'orchard-ladder-press';
    this.game.gfx.scene.add(this.group);
    try { const g = this.game.city.heightAt(CX, CZ); if (Number.isFinite(g)) this.groundY = g; } catch { /* flat fallback */ }
    for (const t of TREES) this.trees.push({ ...t, climbT: t.high ? 3.6 : 1.6, cool: 0, fruit: true, canopyY: t.high ? 4.6 : 3.2 });
    this.build();
    this.buildTrees();
    this.ring = inst.add('ring', { x: PRESS_X, y: this.groundY + 0.06, z: PRESS_Z, scale: 2.4, color: 0x3cdc5a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'press', name: 'PRESS', glyph: 'P', bg: '#c26a1e',
      rows: () => [
        { t: 'Orchard Press', s: this.running ? `${this.pressed}/${NEED} pressed - ${Math.ceil(this.left)}s left` : `09:00-18:00 - 4 press runs pay ${PAY.job} dollars`, c: '#ff9f2e' },
        { t: 'Start the press shift', s: 'Low trees are fast, high trees need the press open', act: () => this.start() },
      ],
    });
    this.spawnVan();
    this.buildBarrelBench();
    this.belt = new BeltGround(game.gfx.scene, { name: 'CIDER ORCHARD', x0: 525, x1: 569, z0: 280, z1: 320, hole: [530, 564, 285, 315], gate: ['w', 300], path: [[505.6, 300]], floor: 'gravel', edge: 'fence', trees: [[521, 282], [573, 282], [521, 318], [573, 300]], tree: 'round', people: [[526, 298, 1.5], [526, 302, 3.1], [526, 292, 1.2], [526, 308, 3.1]] });
  }

  /** Cider barrel on its side as a bench for two at (528, 290): brass tap, three mugs. One merged mesh. */
  private buildBarrelBench() {
    const x = 528, z = 290;
    let gy = this.groundY;
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) gy = y; } catch { /* flat fallback */ }
    const p: THREE.BufferGeometry[] = [];
    const barrel = new THREE.CylinderGeometry(0.6, 0.6, 1.2, 16, 1); barrel.rotateZ(Math.PI / 2); barrel.translate(x, gy + 0.6, z);
    p.push(vc(flatVc(barrel), 0x8a5a2e));
    for (const dx of [-0.45, 0, 0.45]) {
      const band = new THREE.CylinderGeometry(0.615, 0.615, 0.07, 16, 1); band.rotateZ(Math.PI / 2); band.translate(x + dx, gy + 0.6, z);
      p.push(vc(flatVc(band), 0x2c3134));
    }
    const top = new THREE.CylinderGeometry(0.12, 0.12, 0.22, 10); top.translate(x - 0.3, gy + 1.22, z);
    p.push(vc(flatVc(top), 0xc9a227));
    const spout = new THREE.CylinderGeometry(0.035, 0.035, 0.28, 8); spout.rotateX(Math.PI / 2.4); spout.translate(x - 0.3, gy + 1.32, z + 0.12);
    p.push(vc(flatVc(spout), 0xc9a227));
    for (let i = 0; i < 3; i++) {
      const mug = new THREE.CylinderGeometry(0.07, 0.06, 0.12, 10); mug.translate(x + 0.02 + i * 0.2, gy + 1.25, z);
      p.push(vc(flatVc(mug), 0xefe4cc));
      const fill = new THREE.CylinderGeometry(0.06, 0.06, 0.03, 10); fill.translate(x + 0.02 + i * 0.2, gy + 1.305, z);
      p.push(vc(flatVc(fill), 0xd98a1e));
    }
    const geo = mergeGeometries(p, false); p.forEach((g) => g.dispose());
    if (!geo) return;
    this.idea = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.15 }));
    this.idea.name = 'orchard-barrel-bench'; this.idea.castShadow = false;
    this.game.gfx.scene.add(this.idea);
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 18; }
  busy(): boolean { return this.running; }

  private spawnVan() {
    if (typeof (this.game as any).spawnVehicle !== 'function') return;
    try {
      const v = this.game.spawnVehicle('van', new THREE.Vector3(PRESS_X - 10, this.groundY + 0.9, PRESS_Z + 9), Math.PI / 2, 0x7a4a22);
      if (v) { const inp = (v as any).input; if (inp) inp.handbrake = true; this.parked = v; }
    } catch { this.parked = null; }
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    parts.push(g);
    return g;
  }

  private build() {
    const gy = this.groundY;
    // orchard flat pad
    const padParts: THREE.BufferGeometry[] = [];
    this.box(padParts, 34, 0.14, 30, CX + 2, gy + 0.07, CZ);
    const padGeo = mergeGeometries(padParts, false);
    if (padGeo) { this.myGeos.push(padGeo); const pad = new THREE.Mesh(padGeo, mats.std({ color: 0x9a8a5f, roughness: 0.95 })); pad.receiveShadow = true; pad.matrixAutoUpdate = false; pad.updateMatrix(); this.group.add(pad); }
    // press machine: wooden frame + steel vat, screw and flywheel, merged per material
    const wood: THREE.BufferGeometry[] = [];
    this.box(wood, 3.2, 0.35, 2.2, PRESS_X, gy + 0.18, PRESS_Z);
    this.box(wood, 0.3, 2.2, 0.3, PRESS_X - 1.35, gy + 1.1, PRESS_Z - 0.85);
    this.box(wood, 0.3, 2.2, 0.3, PRESS_X + 1.35, gy + 1.1, PRESS_Z - 0.85);
    this.box(wood, 0.3, 2.2, 0.3, PRESS_X - 1.35, gy + 1.1, PRESS_Z + 0.85);
    this.box(wood, 0.3, 2.2, 0.3, PRESS_X + 1.35, gy + 1.1, PRESS_Z + 0.85);
    this.box(wood, 3.0, 0.25, 1.9, PRESS_X, gy + 2.25, PRESS_Z);
    const steel: THREE.BufferGeometry[] = [];
    this.box(steel, 2.2, 0.9, 1.5, PRESS_X, gy + 0.85, PRESS_Z);
    this.box(steel, 0.25, 1.3, 0.25, PRESS_X - 1.0, gy + 1.9, PRESS_Z);
    this.box(steel, 0.25, 1.3, 0.25, PRESS_X + 1.0, gy + 1.9, PRESS_Z);
    this.box(steel, 2.4, 0.22, 1.7, PRESS_X, gy + 2.85, PRESS_Z);
    this.box(steel, 0.35, 0.9, 0.35, PRESS_X, gy + 2.2, PRESS_Z); // screw stem
    const fly = new THREE.CylinderGeometry(0.55, 0.55, 0.18, 18).toNonIndexed();
    fly.rotateX(Math.PI / 2); fly.translate(PRESS_X + 1.85, gy + 1.5, PRESS_Z);
    steel.push(fly);
    // press-side barrel: real prop barrel below, at (PRESS_X - 2.6, PRESS_Z + 1.6)
    const woodGeo = mergeGeometries(wood, false);
    if (woodGeo) { this.myGeos.push(woodGeo); const m = new THREE.Mesh(woodGeo, mats.look('wood')); m.castShadow = false; m.receiveShadow = true; this.group.add(m); }
    inst.add(prop('barrel'), { x: PRESS_X - 2.6, y: gy, z: PRESS_Z + 1.6, scale: 1.12, owner: this.group });
    const steelGeo = mergeGeometries(steel, false);
    if (steelGeo) { this.myGeos.push(steelGeo); const m = new THREE.Mesh(steelGeo, mats.std({ color: 0x6d7278, roughness: 0.35, metalness: 0.75 })); m.castShadow = false; this.group.add(m); }
    // status lamp on the press (unique material: green open, red closed)
    this.pressMat = mats.unique({ color: 0x111111, emissive: 0x3cdc5a, emissiveIntensity: 1.4 });
    const lampGeo = new THREE.SphereGeometry(0.22, 12, 10);
    this.myGeos.push(lampGeo);
    this.pressLight = new THREE.Mesh(lampGeo, this.pressMat);
    this.pressLight.position.set(PRESS_X, gy + 3.25, PRESS_Z);
    this.group.add(this.pressLight);
    props.add(this.group, 'stall', { x: PRESS_X, y: gy, z: PRESS_Z - 3.4, rotY: 0, text: 'ORCHARD PRESS', color: 0xc26a1e });
    props.add(this.group, 'neon', { x: PRESS_X, y: gy + 3.8, z: PRESS_Z - 3.4, text: 'PRESS', color: 0xff9f2e });
    props.add(this.group, 'lamp', { x: PRESS_X - 3, y: gy, z: PRESS_Z + 2.4, color: 0xffd98a });
    props.add(this.group, 'crates', { x: PRESS_X + 2.8, y: gy, z: PRESS_Z - 2.2, rotY: 0.4, color: 0x8a6a40 });
    props.add(this.group, 'pallets', { x: PRESS_X + 3.2, y: gy, z: PRESS_Z + 2.2, rotY: -0.3, color: 0x9a7a4a });
    props.add(this.group, 'cones', { x: PRESS_X - 4.5, y: gy, z: PRESS_Z + 3.2, rotY: Math.PI / 2, color: 0xff7a1e });
  }

  private buildTrees() {
    const gy = this.groundY;
    const wood: THREE.BufferGeometry[] = [];
    for (const t of this.trees) {
      const trunk = new THREE.CylinderGeometry(0.22, 0.32, t.high ? 4.2 : 2.8, 8).toNonIndexed();
      trunk.translate(t.x, gy + (t.high ? 2.1 : 1.4), t.z);
      wood.push(trunk);
      // ladder: two rails + rungs, leaning against the trunk
      const top = t.high ? 4.4 : 3.1;
      for (const off of [-0.28, 0.28]) {
        const rail = new THREE.BoxGeometry(0.09, top, 0.09).toNonIndexed();
        rail.rotateX(-0.12); rail.translate(t.x + off, gy + top / 2, t.z + 0.55 + top * 0.06);
        wood.push(rail);
      }
      for (let r = 1; r <= Math.floor(top / 0.55); r++) {
        const rung = new THREE.BoxGeometry(0.56, 0.07, 0.07).toNonIndexed();
        const yy = gy + r * 0.55;
        rung.rotateX(-0.12); rung.translate(t.x, yy, t.z + 0.55 + yy * 0.12 / 1);
        wood.push(rung);
      }
    }
    const geo = mergeGeometries(wood, false);
    if (geo) { this.myGeos.push(geo); const m = new THREE.Mesh(geo, mats.look('wood')); m.castShadow = false; m.receiveShadow = true; this.group.add(m); }
    // one tree batch (R3): canopy spheres, one per tree
    this.canopy = inst.batch('sphere', this.trees.length, { owner: this.group });
    for (let i = 0; i < this.trees.length; i++) {
      const t = this.trees[i];
      _m.makeTranslation(t.x, gy + t.canopyY, t.z);
      this.canopy.setMatrixAt(i, _m);
      this.canopy.setColorAt(i, _c.setHex(t.high ? 0x3f8a2e : 0x5a9a34));
    }
    // fruit batch: one glowing cluster per tree, hidden while picked
    this.fruit = inst.batch('orb', this.trees.length, { owner: this.group });
    for (let i = 0; i < this.trees.length; i++) {
      const t = this.trees[i];
      _m.makeTranslation(t.x + 0.5, gy + t.canopyY - 0.7, t.z + 0.3);
      this.fruit.setMatrixAt(i, _m);
      this.fruit.setColorAt(i, _c.setHex(0xffd23f));
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private snd(path: string, vol: number) {
    (this.game as any).audio?.play(path, { volume: vol, position: { x: PRESS_X, y: this.groundY + 1, z: PRESS_Z } });
  }

  start() {
    if (this.disposed || this.running || !this.open() || this.game.player.vehicle || this.game.dead) return;
    this.running = true; this.left = ROUND_S; this.pressed = 0; this.crates = 0;
    this.climbIdx = -1; this.climbProg = 0;
    for (const t of this.trees) { t.fruit = true; t.cool = 0; }
    this.refreshFruit();
    this.windowOpen = this.game.time % CYCLE_S < OPEN_S;
    this.game.bus.emit('mission', { kind: 'start', id: 'orchard-ladder-press', text: 'Press 4 runs - low trees fast, high trees only when open' });
    this.game.hud.toast('ORCHARD PRESS', `4 press runs in 5 minutes - pay ${PAY.job} dollars`);
    this.snd('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  stop(ok = true) {
    if (!this.running) return;
    this.running = false; this.climbIdx = -1; this.climbProg = 0;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'orchard-ladder-press' });
    this.setHud('');
  }

  private refreshFruit() {
    if (!this.fruit) return;
    for (let i = 0; i < this.trees.length; i++) this.fruit.handles[i]?.setVisible(this.trees[i].fruit && this.trees[i].cool <= 0);
  }

  private pressAction() {
    if (!this.running) { this.start(); return; }
    if (this.crates <= 0) { this.game.hud.toast('NO FRUIT', 'Pick a low tree first - high trees only when the press is open'); return; }
    if (!this.windowOpen) {
      this.left = Math.max(0, this.left - PENALTY_S);
      this.game.hud.toast('PRESS CLOSED', `Too late - minus ${PENALTY_S} seconds`);
      this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
      return;
    }
    this.pressed++;
    const used = this.crates; this.crates = 0;
    this.game.hud.toast(`PRESSED ${this.pressed}/${NEED}`, `${used} crate${used > 1 ? 's' : ''} squeezed`);
    this.snd('/assets/audio/kenney-impact-sounds/impactWood_medium_000.ogg', 0.55);
    if (this.pressed >= NEED) {
      this.running = false; this.climbIdx = -1;
      this.game.bus.emit('mission', { kind: 'pass', id: 'orchard-ladder-press' });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'orchard press' });
      this.game.hud.toast('PRESS CHAMPION', `+${PAY.job} dollars - 4 runs in ${Math.ceil(this.left)} seconds to spare`);
      this.setHud('');
    }
  }

  private finishClimb() {
    const t = this.trees[this.climbIdx];
    if (!t) return;
    this.climbIdx = -1; this.climbProg = 0;
    if (t.high && !this.windowOpen) {
      this.left = Math.max(0, this.left - PENALTY_S);
      t.cool = 3;
      this.game.hud.toast('LATE CLIMB', `The press closed while you climbed - minus ${PENALTY_S} seconds`);
      this.snd('/assets/audio/kenney-interface-sounds/error_002.ogg', 0.5);
      return;
    }
    this.crates += t.high ? 2 : 1;
    t.fruit = false; t.cool = 6;
    this.game.hud.toast(t.high ? 'HIGH PICK!' : 'PICKED', t.high ? 'Two crates - press it while open' : 'One crate - carry it to the press');
    this.snd('/assets/audio/kenney-interface-sounds/pluck_001.ogg', 0.5);
    this.refreshFruit();
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.ring?.setVisible(false); this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player?.position;
    if (!p) return;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const atPress = (p.x - PRESS_X) ** 2 + (p.z - PRESS_Z) ** 2 < 4.5 * 4.5;
    // 1 Hz window + pedestrian check, only in a run
    if (this.running) {
      this.winAcc += d;
      if (this.winAcc >= 1) {
        this.winAcc = 0;
        this.windowOpen = this.game.time % CYCLE_S < OPEN_S;
        if (this.pressMat) this.pressMat.emissive.setHex(this.windowOpen ? 0x3cdc5a : 0xff4433);
        const peds: { position?: THREE.Vector3 }[] = (this.game as any).pedestrians?.peds ?? [];
        let n = 0;
        for (let i = 0; i < peds.length; i++) { const q = peds[i].position; if (q && (q.x - PRESS_X) ** 2 + (q.z - PRESS_Z) ** 2 < 625) n++; }
        this.pedsNear = n;
      }
    }
    // tree cooldowns / fruit regrowth
    let fruitDirty = false;
    for (const t of this.trees) if (t.cool > 0) { t.cool -= d; if (t.cool <= 0) { t.cool = 0; t.fruit = true; fruitDirty = true; } }
    if (fruitDirty) this.refreshFruit();
    // climbing: stand by a tree and wait out the ladder clock
    if (this.running && onFoot) {
      let best = -1; let bestD = PICK_R * PICK_R;
      for (let i = 0; i < this.trees.length; i++) {
        const t = this.trees[i];
        if (t.cool > 0) continue;
        const d2 = (p.x - t.x) ** 2 + (p.z - t.z) ** 2;
        if (d2 < bestD) { bestD = d2; best = i; }
      }
      if (best < 0) { this.climbIdx = -1; this.climbProg = 0; }
      else {
        if (best !== this.climbIdx) { this.climbIdx = best; this.climbProg = 0; }
        this.climbProg += d;
        if (this.climbProg >= this.trees[best].climbT) this.finishClimb();
      }
    } else { this.climbIdx = -1; this.climbProg = 0; }
    // press ring + blip + the one offer
    this.ring?.setColor(this.running ? (this.windowOpen ? 0x3cdc5a : 0xff4433) : 0xff9f2e);
    this.ring?.setVisible(true);
    if (this.open() && (!this.running || this.crates > 0)) this.game.frameBlips.push(this.blip);
    if (onFoot && atPress && this.open()) {
      const label = !this.running ? `Start the press shift - 4 runs in 5 minutes, ${PAY.job} dollars`
        : this.crates > 0 ? (this.windowOpen ? `Press ${this.crates} crates - ${this.pressed}/${NEED}, ${Math.ceil(this.left)}s` : `Press closed - wait, ${this.pressed}/${NEED} pressed`)
        : `Pick fruit at the trees - ${this.pressed}/${NEED} pressed, ${Math.ceil(this.left)}s`;
      (this.game as any).interact?.offer({
        id: 'orchard-ladder-press', x: PRESS_X, y: this.groundY + 1, z: PRESS_Z, r: 4.5, priority: 3,
        label, act: () => this.pressAction(),
      });
    }
    if (this.running) {
      this.left -= d;
      if (this.left <= 0) {
        this.left = 0;
        if (this.pressed < NEED) { this.game.hud.toast('TIME UP', `${this.pressed}/${NEED} pressed`); this.stop(false); }
      }
      const t = this.climbIdx >= 0 ? this.trees[this.climbIdx] : null;
      this.setHud(t ? `Climbing ${t.high ? 'high' : 'low'} tree - ${Math.round((this.climbProg / t.climbT) * 100)}% - press ${this.windowOpen ? 'OPEN' : 'CLOSED'}`
        : `PRESS ${this.pressed}/${NEED} - ${Math.ceil(this.left)}s left - crates ${this.crates} - press ${this.windowOpen ? 'OPEN' : 'CLOSED'}`);
    } else if (atPress && onFoot && this.open()) {
      this.setHud(`Orchard press - pick low fast, high only when open, 4 runs pay ${PAY.job} dollars`);
    } else this.setHud('');
  }

  debug() {
    return {
      active: this.running || this.climbIdx >= 0,
      visible: this.group.visible, running: this.running, pressed: this.pressed, crates: this.crates,
      left: Math.round(this.left), windowOpen: this.windowOpen, climbing: this.climbIdx,
      pedsNear: this.pedsNear, open: this.open(), trees: this.trees.length, x: CX, z: CZ,
    };
  }

  dispose() {
    this.belt?.dispose(); this.belt = null;
    this.idea?.removeFromParent(); this.idea?.geometry.dispose(); this.idea = null;
    this.disposed = true; this.running = false;
    if (this.parked) {
      try { if ((this.parked as any) !== (this.game.player as any)?.vehicle && !(this.parked as any)?.destroyed) this.game.removeVehicle(this.parked as never); } catch { /* gone */ }
      this.parked = null;
    }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.pressMat?.dispose();
    this.canopy?.dispose();
    this.fruit?.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).orchardLadderPress;
  }
}
