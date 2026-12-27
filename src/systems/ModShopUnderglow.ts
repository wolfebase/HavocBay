/**
 * S729 [E3] Mod Shop Underglow Studio - light the rig from below.
 * Extends Bayside Customs (ModShop.ts, verified: it owns engine/brakes/tyres/
 * armour/generic glow via profile 'garage'; this file never duplicates those
 * tables and only reads game.feature('ModShop') with ?.). At a mod shop - the
 * studio bay on the pavement at (94,-191), falling back there when ModShop is streamed out -
 * a driver in their own, nearly-stopped car buys underglow tiers:
 *   tier 1 (PAY.petty) centre strip, tier 2 (PAY.job) + two side strips,
 *   tier 3 (PAY.gig)  brighter pulsing rig, no 4th mesh (cap: 3 strips).
 * Each purchase picks the next palette colour. A fit can flicker (25% per
 * tier, so 25/50/75%): hold 1 s to re-seat the strip before the 10 s timer
 * runs out, or the rig goes dark until repaired. Persisted per vehicle kind
 * in profile namespace 'underglow'.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { glowFitted, glowShows, layUnderCar } from '../fx/UnderCar';

const CX = 94, CZ = -191; // pavement strip, 12 m east of the x=82 road (checked free)
const NEAR = 300;
const SPOTS: { x: number; z: number }[] = [
  { x: CX, z: CZ }, { x: -246, z: 164 }, { x: 328, z: -246 }, // ModShop.ts SHOP_SPOTS + fallback bay
];
const TIER_PRICES = [PAY.petty, PAY.job, PAY.gig];
const TIER_NAMES = ['Strip', 'Triple Strip', 'Pulse Rig'];
const COLOURS = [0xff2244, 0xff8800, 0xffe600, 0x33ff66, 0x00e5ff, 0x3366ff, 0xcc33ff, 0xffffff];
const COLOUR_NAMES = ['RED', 'ORANGE', 'AMBER', 'GREEN', 'CYAN', 'BLUE', 'PURPLE', 'WHITE'];
const FLICKER_SECS = 10;
const REPAIR_HOLD = 1;

interface UgState { tier: number; colorIdx: number; }
interface StripSet { vehicle: Vehicle; meshes: THREE.Mesh[]; /** metres beside the car's middle line, per mesh */ side: number[]; }

function emptyState(): UgState { return { tier: 0, colorIdx: 0 }; }

export class ModShopUnderglow implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private strips = new Map<Vehicle, StripSet>();
  private colourMats = new Map<number, THREE.MeshBasicMaterial>();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private showCar: Vehicle | null = null;
  private turntable: THREE.Mesh | null = null;
  private glowMesh: THREE.Mesh | null = null;
  private glowMat: THREE.MeshBasicMaterial | null = null;
  private turnAngle = 0;
  private flickerT = 0;
  private flickerDead = false;
  private flickerVehicle: Vehicle | null = null;
  private t = 0;

  constructor(private game: Game) {
    (game as any).modShopUnderglow = this;
    this.group.name = 'modshop-underglow';
    game.gfx.scene.add(this.group);
    // ModShop may be streamed out on phones; never assume it exists.
    const ms = game.feature<{ debug?: () => unknown }>('ModShop');
    void ms?.debug?.();
    this.buildBay();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#7ff3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildBay(): void {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, color: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      const c = new THREE.Color(color), n = g.attributes.position.count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      g.translate(x, y, z); parts.push(g);
    };
    // Bay runs along z (parallel to the x=82 road): 4 m wide, west edge
    // 12 m off the road centre, so nothing stands in a driving lane.
    // Dark brick and slate only - the teal glow under the show car is the strong colour.
    add(4.0, 0.18, 11.4, 0x3d444c, CX, 0.09, CZ); // slate slab
    add(3.4, 0.1, 9.4, 0x4a525c, CX, 0.22, CZ); // slate pad
    add(4.2, 0.25, 0.25, 0x6e4034, CX, 3.9, CZ - 5.6); // dark-brick headers
    add(4.2, 0.25, 0.25, 0x6e4034, CX, 3.9, CZ + 5.6);
    add(0.25, 3.9, 0.25, 0x6e4034, CX - 2.0, 1.95, CZ - 5.6);
    add(0.25, 3.9, 0.25, 0x6e4034, CX + 2.0, 1.95, CZ - 5.6);
    add(0.25, 3.9, 0.25, 0x6e4034, CX - 2.0, 1.95, CZ + 5.6);
    add(0.25, 3.9, 0.25, 0x6e4034, CX + 2.0, 1.95, CZ + 5.6);
    add(1.4, 1.1, 1.4, 0x3f5a47, CX - 1.1, 0.55, CZ - 4.6); // dark-green tool cabinets
    add(1.4, 1.1, 1.4, 0x3f5a47, CX + 1.1, 0.55, CZ - 4.6);
    add(1.2, 0.5, 1.2, 0x151515, CX - 1.1, 0.25, CZ + 4.6); // spare tyres
    add(1.2, 0.5, 1.2, 0x2a2a2a, CX + 1.1, 0.25, CZ + 4.6);
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // low steel turntable for the dark-blue show car
    this.turntable = new THREE.Mesh(new THREE.CylinderGeometry(2.3, 2.45, 0.18, 28), mats.std({ color: 0x5a5e64, roughness: 0.45, metalness: 0.8 }));
    this.turntable.position.set(CX, 0.28, CZ);
    this.turntable.castShadow = false; this.turntable.receiveShadow = true;
    this.group.add(this.turntable);
    if (typeof this.game.spawnVehicle === 'function') {
      try {
        this.showCar = this.game.spawnVehicle('sports', new THREE.Vector3(CX, 1.0, CZ), Math.PI / 2, 0x14265c);
        this.showCar.input.handbrake = true;
      } catch { this.showCar = null; }
    }
    this.glowMat = mats.uniqueBasic({ color: 0x2de2c8, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    this.glowMesh = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.06, 4.4), this.glowMat);
    this.glowMesh.position.set(CX, 0.42, CZ);
    this.glowMesh.rotation.y = Math.PI / 2;
    this.glowMesh.renderOrder = 3;
    this.group.add(this.glowMesh);
    const sign = props.add(this.group, 'sign', { x: CX + 3.2, y: 0.1, z: CZ, rotY: -Math.PI / 2, text: 'UNDERGLOW', color: 0x4a525c });
    sign.scale.setScalar(0.7);
    props.add(this.group, 'lamp', { x: CX + 3.2, z: CZ + 5.2, color: 0xffd27a });
  }

  private stateOf(v: Vehicle): UgState {
    const saved = (this.game as any).profile?.get('underglow', v.kind, null) as UgState | null;
    if (saved && typeof saved.tier === 'number') return { tier: Math.min(3, Math.max(0, saved.tier | 0)), colorIdx: ((saved.colorIdx | 0) % COLOURS.length + COLOURS.length) % COLOURS.length };
    const live = v.userData.underglowStudio as UgState | undefined;
    return live ? { ...live } : emptyState();
  }

  private save(v: Vehicle, s: UgState): void {
    v.userData.underglowStudio = { ...s };
    (this.game as any).profile?.set('underglow', v.kind, { ...s });
  }

  private colourMat(idx: number): THREE.MeshBasicMaterial {
    let m = this.colourMats.get(idx);
    if (!m) {
      m = mats.basic({ color: COLOURS[idx], transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
      this.colourMats.set(idx, m);
    }
    return m;
  }

  /** Rebuild (or upgrade) the <=3 strip meshes for a vehicle. */
  private buildStrips(v: Vehicle): void {
    const s = this.stateOf(v);
    const old = this.strips.get(v);
    if (old) { for (const m of old.meshes) { this.game.gfx.scene.remove(m); m.geometry.dispose(); } this.strips.delete(v); }
    if (s.tier <= 0) return;
    const len = Math.max(2.6, v.spec.hz * 2 * 0.92);
    const meshes: THREE.Mesh[] = [], side: number[] = [];
    const mk = (w: number, xOff: number) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(len, w), this.colourMat(s.colorIdx));
      m.userData.noBatch = true; m.castShadow = false; m.renderOrder = 3;
      layUnderCar(m, v, xOff);
      this.game.gfx.scene.add(m); meshes.push(m); side.push(xOff);
    };
    mk(0.3, 0);
    if (s.tier >= 2) { const e = v.spec.hx + 0.04; mk(0.16, -e); mk(0.16, e); } // along the sills: further in, the body hides them
    this.strips.set(v, { vehicle: v, meshes, side });
  }

  private charge(price: number): boolean {
    if (this.game.player.cash < price) { this.game.hud.toast('SHORT ON CASH', `need ${price} dollars`); return false; }
    this.game.bus.emit('cash', { amount: -price, reason: 'modshop underglow' });
    return true;
  }

  private buy(v: Vehicle): void {
    const s = this.stateOf(v);
    if (s.tier >= 3) return;
    const price = TIER_PRICES[s.tier];
    if (!this.charge(price)) return;
    s.tier++;
    s.colorIdx = (s.colorIdx + 1) % COLOURS.length;
    this.save(v, s); glowFitted(v, 'strips'); this.buildStrips(v);
    this.game.hud.toast('UNDERGLOW FITTED', `${TIER_NAMES[s.tier - 1]} in ${COLOUR_NAMES[s.colorIdx]} - ${price} dollars`);
    this.game.shake = Math.max(this.game.shake, 0.02);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: v.position });
    if (s.tier >= 3 && this.game.gfx.night > 0.5) this.game.bus.emit('crime', { kind: 'neon-rig', heat: 10, position: v.position.clone() });
    // Flicker: 25% per tier. 10 s to re-seat, or the rig goes dark.
    if (Math.random() < 0.25 * s.tier) {
      this.flickerT = FLICKER_SECS; this.flickerDead = false; this.flickerVehicle = v;
      this.game.hud.toast('STRIP FLICKERING', 'Hold to re-seat the strip before it dies');
    }
  }

  private swapColour(v: Vehicle): void {
    const s = this.stateOf(v);
    if (s.tier <= 0 || !this.charge(PAY.petty)) return;
    s.colorIdx = (s.colorIdx + 1) % COLOURS.length;
    this.save(v, s); glowFitted(v, 'strips');
    const set = this.strips.get(v); if (set) for (const m of set.meshes) m.material = this.colourMat(s.colorIdx);
    this.game.hud.toast('COLOUR SWAPPED', `Underglow now ${COLOUR_NAMES[s.colorIdx]} - ${PAY.petty} dollars`);
  }

  private repair(v: Vehicle): void {
    if (this.flickerVehicle !== v) this.flickerVehicle = v;
    this.flickerT = 0; this.flickerDead = false;
    this.game.hud.toast('STRIP RE-SEATED', 'Underglow steady');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: v.position });
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.flickerT > 0; }

  update(dt: number): void {
    if (this.disposed) return;
    this.t += dt;
    const cam = this.game.gfx.camera.position;
    const nearBay = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = nearBay;
    if (nearBay) { // turntable turns once a minute; the glow stays under the show car
      this.turnAngle += dt * (Math.PI * 2 / 60);
      if (this.turntable) this.turntable.rotation.y = this.turnAngle;
      if (this.showCar && !this.showCar.destroyed && this.game.player.vehicle !== this.showCar) {
        try {
          this.showCar.body.setRotation({ x: 0, y: Math.sin((Math.PI / 2 + this.turnAngle) / 2), z: 0, w: Math.cos((Math.PI / 2 + this.turnAngle) / 2) }, true);
          this.showCar.body.setTranslation({ x: CX, y: 1.0, z: CZ }, true);
          this.showCar.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
          this.showCar.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
          this.showCar.input.handbrake = true;
        } catch { /* body gone */ }
      }
      if (this.glowMesh) {
        this.glowMesh.rotation.y = Math.PI / 2 + this.turnAngle;
        this.glowMesh.visible = this.showCar !== null && !this.showCar.destroyed;
        if (this.glowMat) this.glowMat.opacity = 0.45 + Math.sin(this.t * 2.4) * 0.1;
      }
    }
    this.game.frameBlips.push({ x: CX, z: CZ, color: '#22d3ee', size: 8 });

    // Flicker countdown (10 s) then dark until repaired.
    if (this.flickerT > 0) {
      this.flickerT -= dt;
      if (this.flickerT <= 0) { this.flickerT = 0; this.flickerDead = true; this.game.hud.toast('STRIP WENT DARK', 'Hold at the bay to re-seat it'); }
    }

    // Follow / prune strips; prune vehicles no longer in the world.
    let stale: Vehicle[] | null = null;
    for (const set of this.strips.values()) {
      const v = set.vehicle;
      if (!this.game.vehicles.includes(v) || v.destroyed) { (stale ??= []).push(v); continue; }
      const vis = (v.position.x - cam.x) ** 2 + (v.position.z - cam.z) ** 2 < NEAR * NEAR && glowShows(v, 'strips');
      const tier = this.stateOf(v).tier;
      const flickering = (this.flickerT > 0 || this.flickerDead) && this.flickerVehicle === v;
      for (let i = 0; i < set.meshes.length; i++) {
        const m = set.meshes[i];
        m.visible = vis && !this.flickerDead && (!flickering || Math.floor(this.t * 9 + i * 2) % 3 !== 0);
        if (!vis) continue;
        layUnderCar(m, v, set.side[i]);
        if (tier >= 3 && m.visible) m.scale.set(1 + Math.sin(this.t * 6 + i) * 0.03, 1, 1);
        else m.scale.set(1, 1, 1);
      }
    }
    if (stale) for (const v of stale) { const set = this.strips.get(v); if (set) { for (const m of set.meshes) { this.game.gfx.scene.remove(m); m.geometry.dispose(); } this.strips.delete(v); } }

    // Restore a saved fit when the player enters their car; on foot: no offers.
    const pv = this.game.player.vehicle;
    if (pv && pv.driver === 'player' && !pv.destroyed && !this.strips.has(pv) && this.stateOf(pv).tier > 0) this.buildStrips(pv);

    if (!pv || pv.driver !== 'player' || this.game.dead || Math.abs(pv.speed) * 3.6 >= 8) { this.setHud(''); return; }
    const interact = (this.game as any).interact;
    if (!interact) return;
    let nearSpot = false;
    for (const spot of SPOTS) if ((pv.position.x - spot.x) ** 2 + (pv.position.z - spot.z) ** 2 < 64) nearSpot = true;
    if (!nearSpot) { this.setHud(''); return; }
    const s = this.stateOf(pv);
    if ((this.flickerT > 0 || this.flickerDead) && this.flickerVehicle === pv) {
      interact.offer({ id: 'underglow-repair', x: pv.position.x, y: 1, z: pv.position.z, r: 8, vehicleOk: true, priority: 9, hold: REPAIR_HOLD,
        label: this.flickerT > 0 ? `Re-seat flickering strip - ${Math.ceil(this.flickerT)} s left` : 'Re-seat dark strip', act: () => this.repair(pv) });
      this.setHud(this.flickerT > 0 ? `Strip flickering - hold to re-seat (${Math.ceil(this.flickerT)} s)` : 'Strip dark - hold to re-seat it');
      return;
    }
    if (s.tier < 3) {
      const next = COLOUR_NAMES[(s.colorIdx + 1) % COLOURS.length];
      interact.offer({ id: 'underglow-buy', x: pv.position.x, y: 1, z: pv.position.z, r: 8, vehicleOk: true, priority: 6,
        label: `Fit Underglow ${TIER_NAMES[s.tier]} in ${next} - ${TIER_PRICES[s.tier]} dollars`, act: () => this.buy(pv) });
      this.setHud(`Underglow tier ${s.tier}/3${s.tier ? ` - ${COLOUR_NAMES[s.colorIdx]}` : ''} - next: ${TIER_NAMES[s.tier]} ${next} (${TIER_PRICES[s.tier]} dollars)`);
    } else {
      interact.offer({ id: 'underglow-colour', x: pv.position.x, y: 1, z: pv.position.z, r: 8, vehicleOk: true, priority: 6,
        label: `Swap underglow colour - ${PAY.petty} dollars`, act: () => this.swapColour(pv) });
      this.setHud(`Underglow Pulse Rig - ${COLOUR_NAMES[s.colorIdx]} - swap colour for ${PAY.petty} dollars`);
    }
  }

  debug() {
    let visible = false;
    for (const set of this.strips.values()) if (set.meshes.some((m) => m.visible)) { visible = true; break; }
    const pv = this.game.player.vehicle;
    return { active: this.strips.size > 0 || this.flickerT > 0, visible: visible || this.group.visible,
      showCar: !!this.showCar && !this.showCar.destroyed, turntable: this.turnAngle % (Math.PI * 2),
      tier: pv ? this.stateOf(pv).tier : 0, color: pv ? COLOUR_NAMES[this.stateOf(pv).colorIdx] : 'NONE',
      flickering: this.flickerT > 0, dark: this.flickerDead, strips: [...this.strips.values()].reduce((a, s) => a + s.meshes.length, 0) };
  }

  dispose(): void {
    this.disposed = true;
    if (this.showCar && !this.showCar.destroyed && this.game.player.vehicle !== this.showCar) {
      try { this.game.removeVehicle(this.showCar); } catch { /* already gone */ }
    }
    this.showCar = null;
    if (this.glowMat) { this.glowMat.dispose(); this.glowMat = null; }
    for (const set of this.strips.values()) for (const m of set.meshes) { this.game.gfx.scene.remove(m); m.geometry.dispose(); }
    this.strips.clear();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).modShopUnderglow;
  }
}
