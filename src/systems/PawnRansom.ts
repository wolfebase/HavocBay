import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import type { Vehicle } from '../entities/Vehicle';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

const CX = 257;
const MAIN_Z = -287;
const NEAR = 280;
const RUN_TIME = 240;
const OPEN_H = 12;
const CLOSE_H = 19;
const FRONT_X = 255.6;          // shop-front wall, 9.6 m east of the 246 road line (sidewalk)
const WIN_Z = MAIN_Z;           // window centre
const WIN_HALF = 9;             // window spans z -296..-278
const LOCK_TIME = 10;           // clerk locks the till for 10 s on heat
const _m4 = new THREE.Matrix4();
const _col = new THREE.Color();

const COUNTERS: { x: number; z: number; owner: string; ask: number }[] = [
  { x: CX, z: -275, owner: 'Marta', ask: 480 },
  { x: CX, z: -287, owner: 'Derek', ask: 620 },
  { x: CX, z: -299, owner: 'June', ask: 750 },
  { x: CX, z: -311, owner: 'Oscar', ask: 900 },
];

interface Counter {
  def: (typeof COUNTERS)[number];
  state: 0 | 1 | 2;
  attempts: number;
  trayMat: THREE.MeshStandardMaterial;
  owner: CharacterModel;
}

export class PawnRansom implements System {
  static anchor = { x: 287, z: -287, r: 140 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private talking = false;
  private timeLeft = 0;
  private open = false;
  private prevOpen = false;
  private blip: Blip = { x: CX, z: MAIN_Z, color: '#ffd23f', size: 10 };
  private ring: InstHandle;
  private counters: Counter[] = [];
  private trayGeo: THREE.BufferGeometry | null = null;
  private counterGeos: THREE.BufferGeometry[] = [];
  private shopGeos: THREE.BufferGeometry[] = [];
  private windowGlow: THREE.MeshStandardMaterial | null = null;
  private grille: THREE.Group | null = null;
  private grilleGeo: THREE.BufferGeometry | null = null;
  private grilleY = 3.4;          // open: parked above the window
  private grilleFrom = 3.4;
  private grilleTo = 3.4;
  private grilleT = 1;            // 1 = settled; animates only on a heat/lock change
  private fenced = 0;             // items fenced this run: the window is the clock
  private lockLeft = 0;           // clerk locked up countdown
  private prevWanted = 0;
  private clerk: CharacterModel | null = null;
  private kerbCar: Vehicle | null = null;
  private golds: InstBatch | null = null;
  private watches: InstBatch | null = null;
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[205, -257, 'the coal hatch'], [235, -136, 'the violin shop'], [235, -41, "the barber's stairs"]], 120, 'heirlooms');
    (game as any).pawnRansom = this;
    this.group.name = 'pawn-ransom';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.buildCounters();
    this.buildShopfront();
    this.buildClerk();
    this.spawnKerbCar();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: MAIN_Z, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.ring.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.registerPhone();
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down - the shop closed the till'); });
  }

  busy(): boolean { return this.active || this.talking; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.open,
      timeLeft: Math.ceil(this.timeLeft), swapped: this.counters.filter((c) => c.state >= 1).length,
      hagglingDone: this.counters.filter((c) => c.state === 2).length, counters: this.counters.length,
      fenced: this.fenced, locked: this.lockLeft > 0, lockLeft: Math.ceil(this.lockLeft),
      windowLit: 0.35 + this.fenced * 0.45, clerkVisible: this.clerk?.object.visible ?? false,
    };
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'pawn-ransom', name: 'PAWN', glyph: 'P', bg: '#8a6d1f',
      rows: () => [
        { t: 'Pawn Ransom', s: this.active ? `${Math.ceil(this.timeLeft)}s left - ${this.counters.filter((c) => c.state === 2).length}/4 talked down` : this.open ? 'Open 12:00-19:00 - 4 counters' : 'Closed - opens 12:00', c: '#ffd23f' },
        { t: 'Window', s: this.lockLeft > 0 ? `Clerk locked up - ${Math.ceil(this.lockLeft)}s` : `${this.fenced}/4 items lit the window`, c: '#ffd23f' },
        { t: 'Start a heist', s: `${PAY.heist} dollars if all 4 fall`, act: () => { if (this.open) this.start(); } },
      ],
    });
  }

  private buildDressing() {
    props.add(this.group, 'desk', { x: CX, z: MAIN_Z, rotY: -Math.PI / 2, text: 'PAWN' });
    props.add(this.group, 'stall', { x: CX + 8, z: MAIN_Z, rotY: -Math.PI / 2, text: 'PAWN LOANS', color: 0x8a6d1f });
    props.add(this.group, 'neon', { x: FRONT_X - 0.5, y: 4.0, z: MAIN_Z, rotY: -Math.PI / 2, text: 'PAWN', color: 0xffd23f });
    props.add(this.group, 'sign', { x: FRONT_X - 0.4, z: -311, rotY: -Math.PI / 2, text: 'PAWN\nSHOP', color: 0x8a6d1f });
    props.add(this.group, 'lamp', { x: 255.4, z: -275 });
    props.add(this.group, 'lamp', { x: 255.4, z: -311 });
    props.add(this.group, 'crates', { x: CX + 9, z: -282, rotY: 0.2 });
    props.add(this.group, 'barrels', { x: CX + 9, z: -305, rotY: 0.15 });
    props.add(this.group, 'bench', { x: CX + 8, z: MAIN_Z + 6, rotY: -Math.PI / 2 });
  }

  /** Shop front: merged brick wall, lit window band, shelves and a sliding steel grille. One draw for the wall. */
  private buildShopfront() {
    const paint = (g: THREE.BufferGeometry, hex: number) => {
      const c = new THREE.Color(hex);
      const n = g.attributes.position.count;
      const a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    };
    const parts: THREE.BufferGeometry[] = [];
    const z0 = -318, z1 = -268; // front runs 50 m along z
    // sill wall, lintel, piers either side of the window, back wall behind the counters
    parts.push(paint(new THREE.BoxGeometry(0.4, 1.1, z1 - z0).translate(FRONT_X, 0.55, (z0 + z1) / 2), 0x7a3b28));
    parts.push(paint(new THREE.BoxGeometry(0.4, 1.5, z1 - z0).translate(FRONT_X, 3.85, (z0 + z1) / 2), 0x8a4630));
    parts.push(paint(new THREE.BoxGeometry(0.4, 4.6, (WIN_Z - WIN_HALF) - z0).translate(FRONT_X, 2.3, (z0 + WIN_Z - WIN_HALF) / 2), 0x7a3b28));
    parts.push(paint(new THREE.BoxGeometry(0.4, 4.6, z1 - (WIN_Z + WIN_HALF)).translate(FRONT_X, 2.3, (WIN_Z + WIN_HALF + z1) / 2), 0x7a3b28));
    parts.push(paint(new THREE.BoxGeometry(0.4, 4.6, z1 - z0).translate(259.8, 2.3, (z0 + z1) / 2), 0x4a3a2c));
    parts.push(paint(new THREE.BoxGeometry(0.3, 0.16, WIN_HALF * 2).translate(FRONT_X, 3.12, WIN_Z), 0xffd23f)); // gold lintel
    parts.push(paint(new THREE.BoxGeometry(0.3, 0.12, WIN_HALF * 2).translate(FRONT_X, 1.06, WIN_Z), 0x2a2118)); // sill
    // shelves inside the window (x just behind the glass)
    for (const y of [1.35, 2.0, 2.65]) parts.push(paint(new THREE.BoxGeometry(0.9, 0.07, WIN_HALF * 2 - 1).translate(257.3, y, WIN_Z), 0x6a4a2a));
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.shopGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Lit glass: brightness is the clock - every fenced item lights it brighter.
    this.windowGlow = mats.unique({ color: 0x2a1c08, emissive: 0xffb02e, emissiveIntensity: 0.35, roughness: 0.4 });
    const glassGeo = new THREE.PlaneGeometry(WIN_HALF * 2, 2.0);
    this.shopGeos.push(glassGeo);
    const glass = new THREE.Mesh(glassGeo, this.windowGlow);
    glass.position.set(FRONT_X - 0.05, 2.1, WIN_Z);
    glass.rotation.y = -Math.PI / 2;
    glass.castShadow = false;
    this.group.add(glass);
    // Sliding grille: merged slats + rails, parked above the window, drops over it when the clerk locks up.
    const slats: THREE.BufferGeometry[] = [];
    for (let z = WIN_Z - WIN_HALF + 0.6; z <= WIN_Z + WIN_HALF - 0.4; z += 1.2) {
      slats.push(new THREE.BoxGeometry(0.08, 2.0, 0.08).toNonIndexed().translate(FRONT_X - 0.55, 0, z));
    }
    for (const y of [-0.9, 0, 0.9]) slats.push(new THREE.BoxGeometry(0.08, 0.08, WIN_HALF * 2).toNonIndexed().translate(FRONT_X - 0.55, y, WIN_Z));
    this.grilleGeo = mergeGeometries(slats, false);
    slats.forEach((g) => g.dispose());
    if (this.grilleGeo) {
      this.shopGeos.push(this.grilleGeo);
      this.grille = new THREE.Group();
      this.grille.name = 'pawn-grille';
      const m = new THREE.Mesh(this.grilleGeo, mats.std({ color: 0x3a3f46, metalness: 0.75, roughness: 0.4 }));
      m.castShadow = false;
      this.grille.add(m);
      this.grille.position.set(0, this.grilleY, 0);
      this.group.add(this.grille);
    }
    this.buildWindowItems();
    // The till the clerk locks: a brass-top box on the main counter.
    const tillGeo = new THREE.BoxGeometry(1.0, 0.35, 0.6);
    this.shopGeos.push(tillGeo);
    const till = new THREE.Mesh(tillGeo, mats.std({ color: 0x8a6d1f, metalness: 0.8, roughness: 0.35 }));
    till.position.set(CX, 1.32, MAIN_Z);
    till.castShadow = false;
    this.group.add(till);
  }

  /** Golds and watches on the shelves: two instanced batches, set once at build. */
  private buildWindowItems() {
    const shelvesY = [1.42, 2.07, 2.72];
    this.golds = inst.batch('sphere', 36, { owner: this.group });
    this.watches = inst.batch('box', 24, { owner: this.group });
    let gi = 0, wi = 0;
    for (let s = 0; s < shelvesY.length; s++) {
      for (let k = 0; k < 12; k++) {
        const z = WIN_Z - WIN_HALF + 1.4 + k * 1.55;
        this.golds.setMatrixAt(gi, _m4.makeScale(0.09, 0.09, 0.09).setPosition(257.3, shelvesY[s] + 0.1, z + (k % 2 ? 0.2 : -0.2)));
        this.golds.setColorAt(gi, _col.setHex(k % 3 === 0 ? 0xffd23f : 0xc9972a));
        gi++;
      }
      for (let k = 0; k < 8; k++) {
        const z = WIN_Z - WIN_HALF + 1.9 + k * 2.1;
        this.watches.setMatrixAt(wi, _m4.makeScale(0.13, 0.2, 0.06).setPosition(257.3, shelvesY[s] + 0.12, z));
        this.watches.setColorAt(wi, _col.setHex(wi % 2 === 0 ? 0xd8dce2 : 0xffd23f));
        wi++;
      }
    }
  }

  private buildClerk() {
    const m = new CharacterModel(MODELS.woman);
    m.applyLook(randomLook('worker', true, () => 0.77));
    m.object.position.set(258.8, 0, WIN_Z);
    m.object.rotation.y = -Math.PI / 2; // faces the road through the window
    m.object.visible = false;
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
    this.clerk = m;
  }

  private spawnKerbCar() {
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(254.6, 0.9, WIN_Z), Math.PI, 0x2a6fd8);
      v.input.handbrake = true;
      this.kerbCar = v;
    } catch { this.kerbCar = null; }
  }

  /** The window is the clock: each fenced item brightens the glass and the golds. */
  private setWindowLit() {
    if (!this.windowGlow) return;
    this.windowGlow.emissiveIntensity = this.open || this.active ? 0.35 + this.fenced * 0.45 : 0.15;
    if (this.golds) for (let i = 0; i < 36; i++) this.golds.setColorAt(i, _col.setHex(i % 3 === 0 ? 0xffd23f : 0xc9972a).multiplyScalar(1 + this.fenced * 0.15));
  }

  /** Clerk locks the till: grille slides down over the window for LOCK_TIME seconds. */
  private lockUp(why: string) {
    if (this.lockLeft > 0 && this.lockLeft > LOCK_TIME - 1) return; // already locking
    this.lockLeft = LOCK_TIME;
    this.grilleFrom = this.grilleY; this.grilleTo = 1.1; this.grilleT = 0;
    this.game.hud.toast('CLERK LOCKED UP', `${why} - grille down for ${LOCK_TIME} seconds`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.55, position: this.game.player.position.clone() });
  }

  private stepGrille(dt: number) {
    if (this.lockLeft > 0) {
      this.lockLeft -= dt;
      if (this.lockLeft <= 0) { this.lockLeft = 0; this.grilleFrom = this.grilleY; this.grilleTo = 3.4; this.grilleT = 0; }
    }
    if (this.grilleT < 1 && this.grille) {
      this.grilleT = Math.min(1, this.grilleT + dt * 3.5);
      const t = this.grilleT * this.grilleT * (3 - 2 * this.grilleT);
      this.grilleY = this.grilleFrom + (this.grilleTo - this.grilleFrom) * t;
      this.grille.position.y = this.grilleY;
    }
  }

  private buildCounters() {
    const parts: THREE.BufferGeometry[] = [];
    const paint = (g: THREE.BufferGeometry, hex: number) => {
      const c = new THREE.Color(hex);
      const n = g.attributes.position.count;
      const a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    };
    for (const d of COUNTERS) {
      parts.push(paint(new THREE.BoxGeometry(2.2, 1.05, 1.1).translate(d.x, 0.53, d.z), 0x6a4a2a));
      parts.push(paint(new THREE.BoxGeometry(2.4, 0.09, 1.3).translate(d.x, 1.1, d.z), 0x2a2118));
      parts.push(paint(new THREE.BoxGeometry(0.12, 2.6, 0.12).translate(d.x - 1.1, 1.3, d.z - 0.55), 0x8a6d1f));
      parts.push(paint(new THREE.BoxGeometry(0.12, 2.6, 0.12).translate(d.x + 1.1, 1.3, d.z - 0.55), 0x8a6d1f));
      parts.push(paint(new THREE.BoxGeometry(2.4, 0.1, 0.12).translate(d.x, 2.65, d.z - 0.55), 0xffd23f));
    }
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
      this.counterGeos.push(geo);
    }
    this.trayGeo = new THREE.BoxGeometry(1.1, 0.09, 0.7);
    COUNTERS.forEach((d, i) => {
      const female = i % 2 === 1;
      const trayMat = mats.unique({ color: 0xffd23f, metalness: 0.85, roughness: 0.25, emissive: 0x554400, emissiveIntensity: 0.6 });
      const tray = new THREE.Mesh(this.trayGeo!, trayMat);
      tray.position.set(d.x, 1.2, d.z);
      tray.castShadow = false;
      this.group.add(tray);
      const model = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      model.applyLook(randomLook('worker', female, () => 0.3 + i * 0.11));
      model.object.position.set(d.x + 2.2, 0, d.z);
      model.object.rotation.y = -Math.PI / 2;
      model.object.visible = false;
      model.whenReady.then(() => { if (!this.disposed) model.play('idle', 0); }).catch(() => {});
      this.group.add(model.object);
      this.counters.push({ def: d, state: 0, attempts: 0, trayMat, owner: model });
    });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private dist(x: number, z: number) {
    const p = this.game.player.position;
    return Math.hypot(p.x - x, p.z - z);
  }

  private onFoot() { return !this.game.player.vehicle && !this.game.dead; }

  private setOwnersVisible(v: boolean) {
    for (const c of this.counters) c.owner.object.visible = v;
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.timeLeft = RUN_TIME;
    this.fenced = 0;
    this.lockLeft = 0;
    this.grilleY = 3.4; this.grilleFrom = 3.4; this.grilleTo = 3.4; this.grilleT = 1;
    if (this.grille) this.grille.position.y = 3.4;
    this.setWindowLit();
    for (const c of this.counters) {
      c.state = 0; c.attempts = 0;
      c.trayMat.color.setHex(0xffd23f);
      c.trayMat.emissive.setHex(0x554400);
    }
    this.setOwnersVisible(true);
    if (this.clerk) this.clerk.object.visible = true;
    this.ring.set(COUNTERS[0].x, 0.06, COUNTERS[0].z, 2.4);
    this.ring.setColor(0xffd23f);
    this.ring.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'pawn-ransom', text: 'Swap 4 jewel trays, talk 4 owners down, then get away' });
    this.game.hud.toast('PAWN RANSOM', '4 trays, 4 owners, 4 minutes - haggle, do not grab');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
  }

  private async startWithTalk() {
    if (this.talking || this.active || !this.open || !this.onFoot()) return;
    const dlg = (this.game as any).dialogue;
    if (!dlg?.play) { this.start(); return; }
    this.talking = true;
    const pick = await dlg.play([
      { who: 'Marta', text: 'Four counters, four trays, and my alarm counts in seconds. You look like a customer who means business.' },
      { who: 'player', text: 'Swap the trays, talk the owners down, keep the change. Yes?', choice: [{ label: 'Start the heist', value: 'yes' }, { label: 'Not yet', value: 'no' }] },
      { who: 'Marta', text: 'Then move quietly. The gun stays in the room, the price stays in your pocket.' },
    ]);
    this.talking = false;
    if (this.disposed || pick === 'no') { this.game.hud.toast('NO DEAL YET', 'The till stays shut.'); return; }
    this.start();
  }

  private nextTarget() {
    for (const c of this.counters) if (c.state < 2) return c;
    return null;
  }

  private async swapTray(c: Counter) {
    if (this.talking || !this.active || c.state !== 0) return;
    const dlg = (this.game as any).dialogue;
    if (dlg?.play) {
      this.talking = true;
      const pick = await dlg.play([
        { who: c.def.owner, text: `This tray is ${c.def.ask} dollars of real jewels. You want to look, friend?` },
        { who: 'player', text: 'Just swapping the display. Keep your hands where they are.', choice: [{ label: 'Swap the trays', value: 'swap' }, { label: 'Walk away', value: 'no' }] },
      ]);
      this.talking = false;
      if (this.disposed || pick !== 'swap') return;
    }
    if (!this.active || c.state !== 0) return;
    c.state = 1;
    c.trayMat.color.setHex(0x9a9a9a);
    c.trayMat.emissive.setHex(0x000000);
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'pawn tray swap' });
    this.fenced++;
    this.setWindowLit();
    this.game.hud.toast(`TRAY FENCED ${this.fenced}/4`, `+${PAY.job} dollars - the window glows brighter, now haggle ${c.def.owner} down`);
    if (this.game.wanted.level > 0) this.lockUp('A hot item crossed the counter');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
    const next = this.nextTarget();
    if (next) this.ring.set(next.def.x, 0.06, next.def.z, 2.4);
  }

  private tripAlarm() {
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.wanted?.addHeat(15);
    this.game.hud.toast('ALARM TRIPPED', '-10 seconds, +15 heat');
    this.lockUp('The alarm tripped');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.6, position: this.game.player.position.clone() });
  }

  private async haggle(c: Counter) {
    if (this.talking || !this.active || c.state !== 1) return;
    const dlg = (this.game as any).dialogue;
    if (!dlg?.play) { this.finishHaggle(c, 'bluff'); return; }
    this.talking = true;
    const pick = await dlg.play([
      { who: c.def.owner, text: `The tray is ${c.def.ask} dollars and I am not selling the story with it.` },
      { who: 'player', text: 'Talk me down, or I talk the price down myself.', choice: [
        { label: 'Charm: I am a regular', value: 'charm' },
        { label: 'Bluff: you need me more', value: 'bluff' },
        { label: 'Threaten: gun stays in the room', value: 'threat' },
        { label: 'Walk away', value: 'no' },
      ] },
    ]);
    this.talking = false;
    if (this.disposed || !this.active || c.state !== 1 || pick === 'no') return;
    if (pick === 'charm' && c.attempts === 0) {
      c.attempts++;
      this.game.hud.toast(`${c.def.owner} LAUGHS`, 'Charm needs a second pass - bluff or press harder');
      return;
    }
    this.finishHaggle(c, pick as string);
  }

  private finishHaggle(c: Counter, how: string) {
    c.state = 2;
    if (how === 'threat') this.tripAlarm();
    const label = how === 'charm' ? 'TALKED DOWN' : how === 'threat' ? 'SCARED INTO IT' : 'BLUFFED DOWN';
    this.game.hud.toast(`${label} - ${c.def.owner}`, `${this.counters.filter((x) => x.state === 2).length}/4 owners talked down`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
    if (this.counters.every((x) => x.state === 2)) {
      this.ring.setVisible(false);
      this.setHud('');
      if (!this.getaway.on) this.getaway.start(() => this.end(true, ''), () => this.end(false, 'The getaway failed'));
    }
    else {
      const next = this.nextTarget();
      if (next) this.ring.set(next.def.x, 0.06, next.def.z, 2.4);
    }
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.ring.setVisible(false);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'pawn-ransom' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'pawn ransom heist' });
      this.game.hud.toast('HEIST BANKED', `All 4 talked down - +${PAY.heist} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_002.ogg', { volume: 0.6, position: this.game.player.position.clone() });
    } else {
      this.game.hud.toast('HEIST BUSTED', why || 'The alarm beat you to the till');
    }
    if (this.clerk) this.clerk.object.visible = this.open;
    this.setHud('');
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - MAIN_Z;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }

    const h = this.game.gfx.timeOfDay;
    this.open = h >= OPEN_H && h < CLOSE_H;
    if (this.open !== this.prevOpen) {
      this.prevOpen = this.open;
      if (!this.active) this.setOwnersVisible(this.open);
      if (this.clerk) this.clerk.object.visible = this.open;
      this.setWindowLit();
    }
    // Heat rising locks the till, whatever raised it.
    const lvl = this.game.wanted.level;
    if (lvl > this.prevWanted && (this.active || this.open)) this.lockUp('Heat is rising');
    this.prevWanted = lvl;
    this.stepGrille(dt);
    if (this.clerk?.object.visible && dx * dx + dz * dz < 120 * 120) this.clerk.update(dt);

    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.end(false, ''); return; }
      const done = this.counters.filter((c) => c.state === 2).length;
      this.setHud(this.lockLeft > 0
        ? `CLERK LOCKED UP - grille down - ${Math.ceil(this.lockLeft)}s - window ${this.fenced}/4 lit`
        : `PAWN RANSOM - ${done}/4 talked down - window ${this.fenced}/4 lit - ${Math.ceil(this.timeLeft)}s`);
      const next = this.nextTarget();
      if (next) {
        this.blip.x = next.def.x; this.blip.z = next.def.z;
        this.game.frameBlips.push(this.blip);
        this.ring.setColor(next.state === 1 ? 0xff9f2e : 0xffd23f);
      }
    } else if (this.open && this.onFoot() && this.dist(CX, MAIN_Z) < 6) {
      this.setHud(this.lockLeft > 0 ? `CLERK LOCKED UP - ${Math.ceil(this.lockLeft)}s` : 'PAWN - fence 4 items, watch the window glow');
    } else if (!this.active) {
      this.setHud('');
    }

    if (!this.onFoot() || this.talking) return;
    if (!this.active && this.open && this.dist(CX, MAIN_Z) < 5) {
      (this.game as any).interact?.offer({
        id: 'pawn-ransom-start', x: CX, y: 1, z: MAIN_Z, r: 5, priority: 3,
        label: 'Start pawn ransom - 4 counters, then get away',
        act: () => { void this.startWithTalk(); },
      });
    }
    if (this.active && this.lockLeft <= 0) {
      for (const c of this.counters) {
        if (this.dist(c.def.x, c.def.z) >= 4.5) continue;
        if (c.state === 0) {
          (this.game as any).interact?.offer({
            id: `pawn-swap-${c.def.owner}`, x: c.def.x, y: 1, z: c.def.z, r: 4.5, priority: 4,
            label: `Swap ${c.def.owner}'s jewel tray - +${PAY.job} dollars`,
            act: () => { void this.swapTray(c); },
          });
        } else if (c.state === 1) {
          (this.game as any).interact?.offer({
            id: `pawn-haggle-${c.def.owner}`, x: c.def.x, y: 1, z: c.def.z, r: 4.5, priority: 4,
            label: `Haggle ${c.def.owner} down from ${c.def.ask} dollars`,
            act: () => { void this.haggle(c); },
          });
        }
      }
    }
    if (near && (this.open || this.active)) {
      for (const c of this.counters) if (c.owner.object.visible) c.owner.update(dt);
    }
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    if (this.active) this.active = false;
    if (this.kerbCar && !this.kerbCar.destroyed && this.game.player.vehicle !== this.kerbCar) this.game.removeVehicle(this.kerbCar);
    this.kerbCar = null;
    this.golds?.dispose(); this.golds = null;
    this.watches?.dispose(); this.watches = null;
    this.windowGlow?.dispose(); this.windowGlow = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.counterGeos) g.dispose();
    for (const g of this.shopGeos) g.dispose();
    if (this.trayGeo) this.trayGeo.dispose();
    for (const c of this.counters) c.trayMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).pawnRansom;
  }
}
