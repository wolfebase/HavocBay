// clearing: 24
// S2640 - Night Market Ambush: steal the stalls, not the street.
// Sight cones over crates: four vendors sweep the aisles. A crate lifted
// inside a cone raises heat; a crate lifted behind a cone pays double.
// The market, not a clock, decides the order.
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -1480, CZ = -1690;
const NEAR = 300;
const OPEN = 19, CLOSE = 23;
const RUN_S = 300;
const VIEW = 12, HALF = 0.55;
const STALL_NAMES = ['NOODLES', 'SPICES', 'LANTERNS', 'SILK TEA'];
const STALL_COLS = [0xff5a2a, 0x2fd8ff, 0xffd23f, 0x7ad37a];
const _m = new THREE.Matrix4();
const _col = new THREE.Color();

interface Vendor {
  model: CharacterModel;
  cone: THREE.Mesh;
  coneMat: THREE.MeshBasicMaterial;
  x: number; z: number; yaw: number; wp: number; wait: number; alert: number; seeT: number;
  path: Array<[number, number]>;
}
interface Crate { x: number; z: number; taken: boolean; ring: InstHandle }

export class NightMarketAmbush implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = 66.9;
  private vendors: Vendor[] = [];
  private crates: Crate[] = [];
  private crateBatch: InstBatch | null = null;
  private coneGeo: THREE.CircleGeometry | null = null;
  private car: unknown = null;
  private spawned = false;
  private active = false;
  private runT = 0;
  private takenCount = 0;
  private sightings = 0;
  private wins = 0;
  private seenNow = false;
  private seeT = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private gateRing: InstHandle;

  constructor(private game: Game) {
    (game as any).nightMarketAmbush = this;
    this.group.name = 'night-market-ambush';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    game.gfx.scene.add(this.group);
    this.build();
    this.gateRing = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ + 16, scale: 3, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(); });
    try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-night-market-ambush') ?? '{}').wins) || 0; } catch { /* first run */ }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'night-market-ambush', name: 'Night Market', glyph: 'N', bg: '#8a2f2f',
      rows: () => [
        { t: 'Night Market Ambush', s: this.active ? `Crates ${this.takenCount}/4 - ${Math.ceil(this.runT)}s left` : `Open ${OPEN}:00-${CLOSE}:00 - entry ${PAY.petty} dollars`, c: '#ffd23f' },
        { t: 'Wins', s: `${this.wins}`, c: '#ffd23f' },
        { t: 'Start ambush', s: this.active ? 'Ambush live' : `Bank +${PAY.heist} dollars, clean +${PAY.score}`, act: () => this.start() },
      ],
    });
  }

  private build() {
    const g = this.gy;
    // Hero: neon over the gate, stall row facing the aisles, lamps, helpers.
    props.add(this.group, 'neon', { x: CX, y: g + 4.2, z: CZ - 9, text: 'MARKET', color: 0xff5a2a });
    props.add(this.group, 'lamp', { x: CX - 8, z: CZ - 6 });
    props.add(this.group, 'lamp', { x: CX + 8, z: CZ - 6 });
    props.add(this.group, 'lamp', { x: CX - 8, z: CZ + 10 });
    props.add(this.group, 'lamp', { x: CX + 8, z: CZ + 10 });
    for (let i = 0; i < 4; i++) {
      props.add(this.group, 'stall', { x: CX - 13.5 + i * 9, y: g, z: CZ - 4, rotY: 0, text: STALL_NAMES[i], color: STALL_COLS[i] });
    }
    props.add(this.group, 'crates', { x: CX - 15, y: g, z: CZ + 4, rotY: 0.2, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: CX + 15, y: g, z: CZ + 4, rotY: -0.15, color: 0x3a6d8a });
    props.add(this.group, 'pallets', { x: CX - 15, y: g, z: CZ + 12, rotY: 0.1, color: 0x9a7a4a });
    props.add(this.group, 'cart', { x: CX + 15, y: g, z: CZ + 12, rotY: -0.3, color: 0xd8322a });
    props.add(this.group, 'bench', { x: CX, y: g, z: CZ + 16, rotY: Math.PI });
    // Four crate markers in one inst batch, tucked between / behind the stalls.
    const spots: Array<[number, number]> = [[CX - 13.5, CZ + 1.5], [CX - 4.5, CZ + 3], [CX + 4.5, CZ + 1.5], [CX + 13.5, CZ + 3]];
    this.crateBatch = inst.batch('box', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.1, 1.1, 1.1), color: 0xb8894a });
    for (let i = 0; i < 4; i++) {
      _m.makeRotationY(i * 0.45); _m.setPosition(spots[i][0], g + 0.55, spots[i][1]);
      this.crateBatch.setMatrixAt(i, _m);
      this.crateBatch.setColorAt(i, _col.setHex(0xb8894a));
      const ring = inst.add('ring', { x: spots[i][0], y: g + 0.06, z: spots[i][1], scale: 1.6, color: 0xffd23f, owner: this.group, visible: false });
      this.crates.push({ x: spots[i][0], z: spots[i][1], taken: false, ring });
    }
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN && h < CLOSE;
  }

  private ensureSpawned() {
    if (this.spawned) return;
    this.spawned = true;
    // One getaway car, parked clear of the aisles on the flat plot.
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 16, this.gy + 0.9, CZ + 16), Math.PI * 0.25, 0x2a6fd8);
      if (v) { this.car = v; (v as any).input.handbrake = true; }
    } catch { this.car = null; }
    // Four vendor peds, each sweeping a small loop around its stall.
    this.coneGeo = new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
    for (let i = 0; i < 4; i++) {
      const sx = CX - 13.5 + i * 9;
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.23 + i * 0.17));
      m.object.position.set(sx, this.gy, CZ + 2);
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      const coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide });
      const cone = new THREE.Mesh(this.coneGeo, coneMat);
      cone.position.set(sx, this.gy + 0.08, CZ + 2); cone.castShadow = false; cone.userData.noBatch = true;
      this.group.add(cone);
      this.vendors.push({
        model: m, cone, coneMat, x: sx, z: CZ + 2, yaw: 0, wp: 0, wait: 0, alert: 0, seeT: 0,
        path: [[sx - 3.5, CZ + 5.5], [sx + 3.5, CZ + 5.5], [sx + 3.5, CZ - 1.5], [sx - 3.5, CZ - 1.5]],
      });
    }
  }

  private dropVendors() {
    for (const v of this.vendors) {
      this.group.remove(v.model.object);
      this.group.remove(v.cone);
      v.coneMat.dispose();
    }
    this.vendors.length = 0;
    if (this.coneGeo) { this.coneGeo.dispose(); this.coneGeo = null; }
  }

  private dropCar() {
    if (this.car && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car as any); } catch { /* already gone */ }
    }
    this.car = null;
  }

  private begin(force: boolean) {
    if (this.active || this.disposed) return;
    if (!force && !charge(this.game, PAY.petty, 'night market ambush entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to slip in`);
      return;
    }
    this.ensureSpawned();
    this.active = true;
    this.runT = RUN_S;
    this.takenCount = 0;
    this.sightings = 0;
    this.crates.forEach((c, i) => {
      c.taken = false;
      c.ring.setVisible(true);
      this.crateBatch?.handles[i]?.setVisible(true);
    });
    for (const v of this.vendors) { v.alert = 0; v.seeT = 0; }
    this.game.bus.emit('mission', { kind: 'start', id: 'night-market-ambush', text: 'Lift 4 crates - stay behind the cones, bank at the blue car' });
    this.game.hud.toast('NIGHT MARKET AMBUSH', 'Lift 4 crates unseen - double pay, seen pays single and +40 heat');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', CX, CZ);
  }

  start() { this.begin(true); }

  stop() {
    if (!this.active) return;
    this.active = false;
    for (const c of this.crates) c.ring.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'night-market-ambush' });
  }

  busy(): boolean { return this.active; }

  private sound(path: string, x: number, z: number) {
    (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(x, this.gy + 1, z) });
  }

  private inCone(v: Vendor, px: number, pz: number): boolean {
    const dx = px - v.x, dz = pz - v.z;
    if (dx * dx + dz * dz >= VIEW * VIEW || dx * dx + dz * dz < 0.25) return false;
    const off = Math.atan2(dx, dz) - v.yaw;
    return Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
  }

  private anyCone(px: number, pz: number): Vendor | null {
    for (const v of this.vendors) if (this.inCone(v, px, pz)) return v;
    return null;
  }

  private lift(i: number) {
    if (!this.active) return;
    const c = this.crates[i];
    if (!c || c.taken) return;
    const seen = this.anyCone(c.x, c.z) !== null;
    c.taken = true;
    this.takenCount++;
    c.ring.setVisible(false);
    this.crateBatch?.handles[i]?.setVisible(false);
    if (seen) {
      this.sightings++;
      this.game.wanted.addHeat(40);
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'night market crate (spotted)' });
      this.game.hud.toast(`CRATE ${this.takenCount}/4 SPOTTED`, `+${PAY.petty} dollars - +40 heat`);
      for (const v of this.vendors) if (this.inCone(v, c.x, c.z)) v.alert = 1;
    } else {
      this.game.bus.emit('cash', { amount: PAY.petty * 2, reason: 'night market crate (unseen)' });
      this.game.hud.toast(`CRATE ${this.takenCount}/4 UNSEEN`, `+${PAY.petty * 2} dollars - double, no heat`);
    }
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', c.x, c.z);
    if (this.takenCount >= 4) {
      this.game.hud.toast('ALL 4 CRATES', this.sightings === 0 ? 'Clean hands - reach the blue getaway car' : 'Reach the blue getaway car to bank');
    }
  }

  private bank() {
    if (!this.active || this.takenCount < 4) return;
    this.active = false;
    const clean = this.sightings === 0;
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'night market ambush banked' });
    if (clean) this.game.bus.emit('cash', { amount: PAY.score, reason: 'night market clean ambush bonus' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'night-market-ambush', text: clean ? 'Clean ambush banked' : 'Ambush banked' });
    this.game.hud.toast(clean ? 'CLEAN AMBUSH BANKED' : 'AMBUSH BANKED', clean ? `+${PAY.heist} and +${PAY.score} dollars` : `+${PAY.heist} dollars`);
    this.wins++;
    try { localStorage.setItem('havocbay-night-market-ambush', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
    for (const c of this.crates) c.ring.setVisible(false);
    this.setHud('');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', CX, CZ);
  }

  private stepVendor(v: Vendor, d: number) {
    if (v.wait > 0) {
      v.wait -= d;
      v.yaw = v.yaw + Math.sin(this.game.time * 1.4 + v.x) * d * 1.1; // scan while paused
    } else {
      const wp = v.path[v.wp];
      const dx = wp[0] - v.x, dz = wp[1] - v.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 1.2) {
        const step = Math.min(dist, 2.3 * d);
        v.x += (dx / dist) * step; v.z += (dz / dist) * step;
        v.yaw = Math.atan2(dx, dz);
        v.model.locomote(2.3);
      } else {
        v.wp = (v.wp + 1) % v.path.length;
        v.wait = 1.6;
      }
    }
    v.model.object.position.set(v.x, this.gy, v.z);
    v.model.object.rotation.y = v.yaw;
    v.model.update(d);
    v.cone.position.set(v.x, this.gy + 0.08, v.z);
    v.cone.rotation.y = v.yaw;
    v.alert = Math.max(0, v.alert - d * 0.35);
    v.coneMat.color.setHex(v.alert > 0.6 ? 0xff4433 : v.alert > 0.05 ? 0xffc833 : 0x66ff99);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.ensureSpawned();
    for (const v of this.vendors) this.stepVendor(v, d);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (!this.active) {
      const open = this.inHours();
      const atGate = (p.x - CX) ** 2 + (p.z - (CZ + 16)) ** 2 < 36;
      this.gateRing.setVisible(open && onFoot && atGate);
      if (open && onFoot && atGate && interact?.offer) {
        interact.offer({
          id: 'night-market-ambush-start', x: CX, y: this.gy + 1, z: CZ + 16, r: 4, priority: 4,
          label: `Slip into the night market - ${PAY.petty} dollars entry, 4 crates, bank +${PAY.heist} dollars`,
          act: () => this.begin(false),
        });
      }
      if (atGate) this.frameBlipsSafe(open);
      this.setHud(atGate && !open ? `Night market opens ${OPEN}:00 - shutters up, cones idle` : '');
      return;
    }
    this.gateRing.setVisible(false);
    this.runT -= d;
    if (this.runT <= 0) { this.runT = 0; this.stop(); this.game.hud.toast('MARKET CLOSED', 'Five minutes up - the stalls pack away'); return; }
    // 5 Hz sight check on the player: warns before a lift goes wrong.
    this.seeT -= d;
    if (this.seeT <= 0) {
      this.seeT = 0.2;
      this.seenNow = onFoot && this.anyCone(p.x, p.z) !== null;
    }
    if (this.takenCount >= 4) {
      const carPos = (this.car as any)?.position;
      const nearCar = carPos && (p.x - carPos.x) ** 2 + (p.z - carPos.z) ** 2 < 36;
      if (nearCar && interact?.offer) {
        interact.offer({
          id: 'night-market-ambush-bank', x: carPos.x, y: this.gy + 1, z: carPos.z, r: 5, priority: 6, vehicleOk: true,
          label: `Bank the haul - +${PAY.heist} dollars${this.sightings === 0 ? ` + clean bonus ${PAY.score}` : ''}`,
          act: () => this.bank(),
        });
      }
      this.frameBlipsSafe(true, carPos);
      this.setHud(`BANK AT THE BLUE CAR - ${Math.ceil(this.runT)}s left`);
      return;
    }
    let offered = false;
    for (let i = 0; i < this.crates.length; i++) {
      const c = this.crates[i];
      if (c.taken) continue;
      if (onFoot && (p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 9) {
        const unseen = this.anyCone(c.x, c.z) === null;
        if (interact?.offer) {
          interact.offer({
            id: `night-market-ambush-crate-${i}`, x: c.x, y: this.gy + 1, z: c.z, r: 3, priority: 6, hold: 1.5,
            label: unseen ? `Lift crate ${this.takenCount + 1}/4 unseen - hold, +${PAY.petty * 2} dollars` : `Lift crate ${this.takenCount + 1}/4 in sight - hold, +${PAY.petty} dollars and +40 heat`,
            act: () => this.lift(i),
          });
        }
        offered = true;
      }
    }
    if (!offered) {
      const next = this.crates.find((c) => !c.taken);
      if (next) this.frameBlipsSafe(true, next);
    }
    const mins = Math.floor(this.runT / 60), secs = Math.floor(this.runT % 60);
    this.setHud(`${this.seenNow ? 'IN A VENDOR SIGHT - ' : ''}CRATES ${this.takenCount}/4 - ${mins}:${String(secs).padStart(2, '0')} left${this.sightings ? ` - ${this.sightings} sighting${this.sightings > 1 ? 's' : ''}` : ''}`);
  }

  private frameBlipsSafe(open: boolean, target?: { x: number; z: number }) {
    if (!open) return;
    this.blip.x = target?.x ?? CX;
    this.blip.z = target?.z ?? CZ + 16;
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.inHours(),
      crates: this.crates.filter((c) => c.taken).length, sightings: this.sightings,
      timeLeft: Math.max(0, Math.ceil(this.runT)), vendors: this.vendors.length,
      car: !!this.car, wins: this.wins, panel: `${CX},${CZ}`,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.stop();
    this.dropCar();
    this.dropVendors();
    for (const c of this.crates) c.ring.remove();
    this.gateRing.remove();
    this.crateBatch?.dispose();
    this.crateBatch = null;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).nightMarketAmbush;
  }
}
