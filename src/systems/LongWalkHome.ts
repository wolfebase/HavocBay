// Idle view: a muted stall, bench, cart and one lamp at (179, -423); the home wall, home ring and parcels show only during a walk.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 179;            // sidewalk line, 15 m off the x=164 road
const SX = 179, SZ = -423; // stall, 13 m off the z=-410 road
const HX = 179, HZ = -513; // home door, 90 m along the sidewalk
const NEAR = 300;
const RUN_S = 240;
const SKIP = 14;           // metres a shortcut skips
const MAX_PEDS = 6;
const _m = new THREE.Matrix4();

type Kind = 'cash' | 'heat' | 'item';

interface Ped {
  model: CharacterModel;
  x: number; z: number;
  used: boolean;
  generated: boolean;
  kind: Kind;
  price: number; // cash dollars, or heat added
  item: string; // item lost on an item shortcut
}

export class LongWalkHome implements System {
  static anchor = { x: SX, z: SZ, r: 140 };
  private group = new THREE.Group();
  private homeGroup = new THREE.Group();
  private disposed = false;
  private active = false;
  private open = false;
  private elapsed = 0;
  private cooldown = 0; // winded after a heat shortcut (10 s)
  private spent = 0;
  private shortcuts = 0;
  private heatTaken = 0;
  private itemsLost = 0;
  private items: string[] = ['brass key', 'lucky coin', 'pocket torch'];
  private peds: Ped[] = [];
  private bestSpent = -1; // cheapest clean finish ever, -1 = never clean
  private homeRing: InstHandle;
  private parcels: InstBatch | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: HX, z: HZ, color: '#ffd23f', size: 9 };

  constructor(private game: Game) {
    (game as any).longWalkHome = this;
    this.group.name = 'long-walk-home';
    this.homeGroup.name = 'long-walk-home-home';
    this.homeGroup.visible = false;
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.homeGroup);
    this.build();
    this.spawnPeds();
    this.homeRing = inst.add('ring', { x: HX, y: 0.06, z: HZ, scale: 2.2, color: 0xffd23f, owner: this.homeGroup, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    try { this.bestSpent = Number(localStorage.getItem('havocbay-long-walk-best')) || -1; } catch { /* first run */ }
  }

  busy() { return this.active; }
  private startBlip = { x: SX, z: SZ, color: '#ffd23f', size: 8 };
  isOpen() { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 2; }

  private build() {
    props.add(this.group, 'stall', { x: SX, z: SZ, rotY: -Math.PI / 2, text: 'HOME WALK', color: 0x9a8a4a });
    props.add(this.group, 'lamp', { x: SX + 4.5, z: SZ + 3.2 });
    props.add(this.group, 'bench', { x: SX - 4.5, z: SZ + 3.8, rotY: 0.3 });
    props.add(this.group, 'cart', { x: SX + 5.2, z: SZ + 4.4, rotY: 0.4, color: 0x9a8a4a });
    // Home front: merged wall + roof, emissive window, door set into the wall.
    const wallParts: THREE.BufferGeometry[] = [];
    const wall = new THREE.BoxGeometry(7, 4.2, 1.2).toNonIndexed(); wall.translate(HX, 2.1, HZ - 2); wallParts.push(wall);
    const roof = new THREE.BoxGeometry(7.8, 0.4, 2.6).toNonIndexed(); roof.translate(HX, 4.45, HZ - 2); wallParts.push(roof);
    const trim = new THREE.BoxGeometry(7.2, 0.25, 1.4).toNonIndexed(); trim.translate(HX, 0.35, HZ - 2); wallParts.push(trim);
    const wallGeo = mergeGeometries(wallParts, false);
    wallParts.forEach((g) => g.dispose());
    if (wallGeo) {
      this.myGeos.push(wallGeo);
      const mesh = new THREE.Mesh(wallGeo, mats.std({ color: 0x7a4a30, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.homeGroup.add(mesh);
    }
    const doorGeo = new THREE.BoxGeometry(1.1, 2.3, 0.15);
    this.myGeos.push(doorGeo);
    const door = new THREE.Mesh(doorGeo, mats.std({ color: 0x2e7d4f, roughness: 0.7 }));
    door.position.set(HX - 1.6, 1.15, HZ - 1.35); door.castShadow = false;
    this.homeGroup.add(door);
    const winGeo = new THREE.BoxGeometry(1.4, 1.1, 0.12);
    this.myGeos.push(winGeo);
    const win = new THREE.Mesh(winGeo, mats.uniqueBasic({ color: 0xffd23f }));
    win.position.set(HX + 1.7, 2.1, HZ - 1.35); win.castShadow = false;
    this.homeGroup.add(win);
    // One stall batch: a parcel by every shortcut ped (set once, never per frame).
    this.parcels = inst.batch('box', MAX_PEDS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.65, 0.45, 0.65) });
    for (let i = 0; i < MAX_PEDS; i++) {
      _m.makeTranslation(SX + 2.4, 0.25, SZ - 24 - i * 13);
      this.parcels.setMatrixAt(i, _m);
    }
  }

  private spawnPeds() {
    for (let i = 0; i < MAX_PEDS; i++) {
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook('casual', i % 2 === 1, () => 0.12 + i * 0.13));
      const x = SX, z = SZ - 24 - i * 13;
      model.object.position.set(x, 0, z);
      model.object.rotation.y = Math.PI; // face the road / player approaching
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      this.group.add(model.object);
      this.peds.push({ model, x, z, used: false, generated: false, kind: 'cash', price: 0, item: '' });
    }
  }

  private resetState() {
    this.elapsed = 0; this.cooldown = 0; this.spent = 0;
    this.shortcuts = 0; this.heatTaken = 0; this.itemsLost = 0;
    this.items = ['brass key', 'lucky coin', 'pocket torch'];
    for (const p of this.peds) { p.used = false; p.generated = false; }
  }

  async start() {
    if (this.disposed || this.active || !this.isOpen()) return;
    const d = (this.game as any).dialogue;
    if (d && typeof d.play === 'function') {
      try {
        const pick = await d.play([
          { who: 'Wren', text: 'Ninety metres home, after dark. The straight walk is free - but every shortcut on the way costs something.' },
          { who: 'player', text: 'Cheap and clean gets the gig. Under 50 dollars, zero stars.', choice: [{ label: 'Walk home', value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
        ]);
        if (this.disposed || pick === 'no') return;
      } catch { /* dialogue optional: start anyway */ }
    }
    this.resetState();
    this.active = true;
    this.homeGroup.visible = true;
    this.homeRing.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'long-walk-home', text: 'Walk home - under 50 dollars, 0 stars' });
    this.game.hud.toast('THE LONG WALK HOME', '90 m home - shortcuts cost cash, heat or an item');
  }

  private stop(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.homeGroup.visible = false;
    this.homeRing.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'long-walk-home' });
  }

  private finish() {
    const stars = this.game.wanted?.level ?? 0;
    const clean = this.spent < 50 && stars === 0;
    if (clean && (this.bestSpent < 0 || this.spent < this.bestSpent)) {
      this.bestSpent = this.spent;
      try { localStorage.setItem('havocbay-long-walk-best', String(this.bestSpent)); } catch { /* private mode */ }
    }
    const paid = clean && this.shortcuts >= 3 ? PAY.gig : clean ? PAY.job : PAY.petty;
    this.game.bus.emit('cash', { amount: paid, reason: 'long walk home' });
    this.game.bus.emit('mission', { kind: clean ? 'pass' : 'fail', id: 'long-walk-home' });
    this.game.hud.toast(clean && this.shortcuts >= 3 ? 'HOME - CLEAN' : clean ? 'HOME' : 'HOME, BUT DIRTY',
      `+${paid} dollars - spent ${this.spent} - ${this.shortcuts} shortcuts - ${stars} stars`);
    this.active = false;
    this.homeGroup.visible = false;
    this.homeRing.setVisible(false);
    this.setHud('');
  }

  // Offers are generated lazily on first approach, priced off what you have
  // already spent: accepting one changes the next offer, so plan the budget.
  private generate(p: Ped, idx: number) {
    p.generated = true;
    const cycle: Kind[] = ['cash', 'heat', 'item', 'cash', 'heat', 'item'];
    p.kind = cycle[idx % cycle.length];
    if (p.kind === 'item' && this.items.length === 0) p.kind = 'cash';
    if (p.kind === 'cash') p.price = 12 + 4 * idx + 6 * this.shortcuts + 8 * this.itemsLost;
    else if (p.kind === 'heat') p.price = 15 + 5 * this.heatTaken + 4 * this.itemsLost;
    else p.item = this.items[this.items.length - 1];
  }

  private labelFor(p: Ped): string {
    if (p.kind === 'cash') return `Shortcut - pay ${p.price} dollars, skip ${SKIP} m`;
    if (p.kind === 'heat') return `Shortcut - +${p.price} heat, skip ${SKIP} m`;
    return `Shortcut - lose your ${p.item}, skip ${SKIP} m`;
  }

  private takeShortcut(p: Ped) {
    if (!this.active || p.used || this.disposed) return;
    if (this.game.player.vehicle || this.game.dead) return;
    if (p.kind === 'cash') {
      if (this.game.player.cash < p.price) { this.game.hud.toast('NOT ENOUGH CASH', `${p.price} dollars needed`); return; }
      this.game.bus.emit('cash', { amount: -p.price, reason: 'long walk shortcut' });
      this.spent += p.price;
    } else if (p.kind === 'heat') {
      try { this.game.wanted.addHeat(p.price); } catch { /* wanted optional */ }
      this.heatTaken++;
      this.cooldown = 10; // heat shortcut costs 10 s winded, no new offers
    } else {
      this.items.pop();
      this.itemsLost++;
    }
    p.used = true;
    this.shortcuts++;
    const pos = this.game.player.position;
    pos.z = Math.max(HZ + 1, pos.z - SKIP);
    pos.x = HX; // alley drops you back on the sidewalk line
    this.game.hud.toast('SHORTCUT TAKEN', p.kind === 'cash' ? `-${p.price} dollars - ${this.spent} spent` : p.kind === 'heat' ? `+${p.price} heat - winded 10 s` : `lost your ${p.item}`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - SX, dz = cam.z - SZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (this.parcels) this.parcels.visible = this.active && this.group.visible;
    if (!this.group.visible) { this.setHud(''); return; }
    this.open = this.isOpen();
    if (this.active) {
      this.elapsed += dt;
      if (this.cooldown > 0) this.cooldown -= dt;
      const p = this.game.player.position;
      const distHome = Math.hypot(p.x - HX, p.z - HZ);
      this.game.frameBlips.push(this.blip);
      if (distHome < 5) { this.finish(); return; }
      if (this.elapsed > RUN_S) {
        this.game.hud.toast('TOO LATE', 'Home can wait until tomorrow');
        this.stop(false);
        return;
      }
      const left = Math.max(0, Math.round(RUN_S - this.elapsed));
      const stars = this.game.wanted?.level ?? 0;
      this.setHud(this.cooldown > 0
        ? `HOME ${Math.round(distHome)}m - winded ${Math.ceil(this.cooldown)}s - spent ${this.spent}`
        : `HOME ${Math.round(distHome)}m - spent ${this.spent} - ${this.shortcuts} shortcuts - ${stars} stars - ${left}s`);
    } else if (this.open && !this.game.player.vehicle && !this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - SX) ** 2 + (p.z - SZ) ** 2 < 36) this.setHud('The Long Walk Home - under 50 dollars, 0 stars');
      else this.setHud('');
    } else {
      this.setHud('');
    }
    if (!this.active && this.open) { this.startBlip.x = SX; this.startBlip.z = SZ; this.game.frameBlips.push(this.startBlip); }
    // An offer counts for one frame only, so it is made in every frame.
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    if (!this.active) {
      if (this.open && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: 'long-walk-home-start', x: SX, y: 1, z: SZ, r: 4, priority: 3,
          label: 'Start the Long Walk Home - 90 m, under 50 dollars, 0 stars',
          act: () => { void this.start(); },
        });
      }
      return;
    }
    if (this.cooldown > 0) return;
    for (let i = 0; i < this.peds.length; i++) {
      const ped = this.peds[i];
      if (ped.used) continue;
      if ((p.x - ped.x) ** 2 + (p.z - ped.z) ** 2 > 20.25) continue; // 4.5 m
      if (!ped.generated) this.generate(ped, i);
      (this.game as any).interact?.offer({
        id: `long-walk-home-ped-${i}`, x: ped.x, y: 1, z: ped.z, r: 4.5, priority: 3,
        label: this.labelFor(ped),
        act: () => this.takeShortcut(ped),
      });
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.open,
      spent: this.spent, shortcuts: this.shortcuts, heatTaken: this.heatTaken,
      itemsLeft: this.items.length, cooldown: this.cooldown,
      home: { x: HX, z: HZ }, peds: this.peds.length, bestSpent: this.bestSpent,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.homeGroup.visible = false;
    this.homeRing.setVisible(false);
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.homeGroup);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.homeRing.remove();
    if (this.parcels) { this.parcels.dispose(); this.parcels = null; }
    this.hud?.remove();
    delete (this.game as any).longWalkHome;
  }
}
