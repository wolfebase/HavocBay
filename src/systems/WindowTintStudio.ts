/**
 * S751 [E3] Window Tint Studio - shade the rig, keep the light.
 * Extends Bayside Customs (ModShop.ts, verified: it owns engine / brakes /
 * tyres / armour / glow / plate and a 0..3 `tint` in profile 'garage' and
 * v.userData.mods; this file never duplicates those tables, only reads
 * game.feature('ModShop') with ?. and mirrors its tint level back in).
 * At a mod shop - the studio bay on the pavement at (70.5,-220), 12 m off
 * street x=82, falling back there when ModShop is streamed out - a driver
 * in their own nearly-stopped car buys
 * tint tiers for PAY.petty / PAY.job / PAY.gig: tier 1 left glass, tier 2
 * adds the right glass and darkens both, tier 3 adds the rear glass at
 * limo darkness. Each tier cycles smoke -> mirror -> limo; at max tier a
 * PAY.petty swap changes finish. A fit can peel (25% per tier): hold 1 s
 * to re-seat the strip before the 10 s timer runs out, or it stays peeled.
 * Strips are children of vehicle.mesh, so syncMesh carries them; at most
 * 3 strip meshes per vehicle. Persisted per vehicle kind in 'windowtint'.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { PAY } from './Bank';

const CX = 70.5, CZ = -220; // pavement booth: 12 m off street x=82, x-span 69..72 stays >8 m from the lane
const NEAR = 300;
const FALLBACK_SPOTS: { x: number; z: number }[] = [
  { x: CX, z: CZ }, { x: -246, z: 164 }, { x: 328, z: -246 }, // ModShop.ts SHOP_SPOTS + fallback bay
];
const TIER_PRICES = [PAY.petty, PAY.job, PAY.gig];
const TIER_OPACITY = [0, 0.45, 0.65, 0.85];
const STYLES = [
  { name: 'SMOKE', color: 0x24313e, roughness: 0.35, metalness: 0.25 },
  { name: 'MIRROR', color: 0x9fc6d6, roughness: 0.12, metalness: 0.9 },
  { name: 'LIMO', color: 0x050607, roughness: 0.25, metalness: 0.45 },
];
const PEEL_SECS = 10;
const REPAIR_HOLD = 1;

interface TintState { tier: number; style: number; }
interface Strip { mesh: THREE.Mesh; base: THREE.Vector3; rotY: number; side: -1 | 0 | 1; }
interface StripSet { vehicle: Vehicle; strips: Strip[]; }

function emptyState(): TintState { return { tier: 0, style: 0 }; }

export class WindowTintStudio implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private spots: { x: number; z: number }[] = FALLBACK_SPOTS;
  private stripSets = new Map<Vehicle, StripSet>();
  private tintMats = new Map<string, THREE.MeshStandardMaterial>();
  private peelMat: THREE.MeshStandardMaterial;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private peelT = 0;
  private peelDead = false;
  private peelVehicle: Vehicle | null = null;
  private peelIndex = 0;
  private t = 0;

  constructor(private game: Game) {
    (game as any).windowTintStudio = this;
    this.group.name = 'window-tint-studio';
    game.gfx.scene.add(this.group);
    this.peelMat = mats.std({ color: 0xaec6d4, roughness: 0.6, metalness: 0.1, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false });
    this.spots = this.resolveSpots();
    this.buildBay();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#bffcff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private resolveSpots(): { x: number; z: number }[] {
    try {
      const ms = this.game.feature('ModShop') as { shops?: { x: number; z: number }[] } | undefined;
      if (ms && Array.isArray(ms.shops) && ms.shops.length) {
        const out: { x: number; z: number }[] = [];
        for (const s of ms.shops) if (Number.isFinite(s.x) && Number.isFinite(s.z)) out.push({ x: s.x, z: s.z });
        if (!out.some((s) => (s.x - CX) ** 2 + (s.z - CZ) ** 2 < 4)) out.unshift({ x: CX, z: CZ });
        return out;
      }
    } catch { /* streamed out: fall back below */ }
    return FALLBACK_SPOTS.slice();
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
    add(3.0, 0.18, 11.4, 0x3a4046, CX, 0.09, CZ); // narrow pavement lift slab
    add(2.6, 0.1, 7.4, 0xd8b13a, CX, 0.22, CZ); // gold lift pad
    add(0.25, 0.25, 11.4, 0x22d3ee, CX - 1.4, 3.9, CZ); // neon headers along the booth
    add(0.25, 0.25, 11.4, 0x22d3ee, CX + 1.4, 3.9, CZ);
    add(0.25, 3.9, 0.25, 0x22d3ee, CX - 1.4, 1.95, CZ - 5.6);
    add(0.25, 3.9, 0.25, 0x22d3ee, CX + 1.4, 1.95, CZ - 5.6);
    add(0.25, 3.9, 0.25, 0x22d3ee, CX - 1.4, 1.95, CZ + 5.6);
    add(0.25, 3.9, 0.25, 0x22d3ee, CX + 1.4, 1.95, CZ + 5.6);
    add(1.0, 1.1, 1.4, 0x7a4a28, CX - 0.8, 0.55, CZ - 4.2); // tool cabinets
    add(1.0, 1.1, 1.4, 0x7a4a28, CX + 0.8, 0.55, CZ - 4.2);
    add(0.9, 0.9, 0.9, 0xb9c0c7, CX - 0.8, 0.45, CZ + 4.2); // tint film rolls
    add(0.9, 0.9, 0.9, 0x5a646d, CX + 0.8, 0.45, CZ + 4.2);
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private modShopTint(v: Vehicle): number {
    const saved = (this.game as any).profile?.get('garage', v.kind, null) as { tint?: unknown } | null;
    if (saved && typeof saved.tint === 'number') return Math.min(3, Math.max(0, saved.tint | 0));
    const live = v.userData.mods as { tint?: unknown } | undefined;
    return live && typeof live.tint === 'number' ? Math.min(3, Math.max(0, live.tint | 0)) : 0;
  }

  private stateOf(v: Vehicle): TintState {
    const saved = (this.game as any).profile?.get('windowtint', v.kind, null) as TintState | null;
    if (saved && typeof saved.tier === 'number') {
      const tier = Math.max(saved.tier | 0, this.modShopTint(v));
      return { tier: Math.min(3, tier), style: ((saved.style | 0) % STYLES.length + STYLES.length) % STYLES.length };
    }
    const live = v.userData.windowTint as TintState | undefined;
    if (live) return { tier: Math.max(live.tier | 0, this.modShopTint(v)), style: ((live.style | 0) % 3 + 3) % 3 };
    return { tier: this.modShopTint(v), style: 0 };
  }

  private save(v: Vehicle, s: TintState): void {
    v.userData.windowTint = { ...s };
    (this.game as any).profile?.set('windowtint', v.kind, { ...s });
    // Mirror into ModShop's own tables without duplicating them.
    const mods = (v.userData.mods ?? {}) as Record<string, unknown>;
    mods.tint = s.tier; v.userData.mods = mods;
    const garage = ((this.game as any).profile?.get('garage', v.kind, null) ?? {}) as Record<string, unknown>;
    garage.tint = s.tier; (this.game as any).profile?.set('garage', v.kind, garage);
  }

  private tintMat(style: number, tier: number): THREE.MeshStandardMaterial {
    const key = `${style}:${tier}`;
    let m = this.tintMats.get(key);
    if (!m) {
      const st = STYLES[style];
      m = mats.std({ color: st.color, roughness: st.roughness, metalness: st.metalness, transparent: true, opacity: TIER_OPACITY[tier], side: THREE.DoubleSide, depthWrite: false });
      this.tintMats.set(key, m);
    }
    return m;
  }

  private removeStrips(v: Vehicle): void {
    const set = this.stripSets.get(v);
    if (!set) return;
    for (const s of set.strips) { s.mesh.parent?.remove(s.mesh); s.mesh.geometry.dispose(); }
    this.stripSets.delete(v);
  }

  /** Rebuild the <=3 tint strips as children of vehicle.mesh. */
  private buildStrips(v: Vehicle): void {
    this.removeStrips(v);
    const s = this.stateOf(v);
    if (s.tier <= 0 || !v.mesh) return;
    const sp = v.spec, y = sp.cy + sp.hy * 0.38, mat = this.tintMat(s.style, s.tier);
    const strips: Strip[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, z: number, rotY: number, side: -1 | 0 | 1) => {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.userData.noBatch = true; mesh.castShadow = false; mesh.renderOrder = 3;
      mesh.position.set(x, y, z); mesh.rotation.y = rotY;
      v.mesh.add(mesh);
      strips.push({ mesh, base: new THREE.Vector3(x, y, z), rotY, side });
    };
    add(new THREE.PlaneGeometry(sp.hz * 2 * 0.62, 0.42), -sp.hx - 0.03, sp.cz, Math.PI / 2, -1);
    if (s.tier >= 2) add(new THREE.PlaneGeometry(sp.hz * 2 * 0.62, 0.42), sp.hx + 0.03, sp.cz, -Math.PI / 2, 1);
    if (s.tier >= 3) add(new THREE.PlaneGeometry(sp.hx * 2 * 0.78, 0.42), 0, sp.cz - sp.hz - 0.03, Math.PI, 0);
    this.stripSets.set(v, { vehicle: v, strips });
    this.applyPeel();
  }

  private applyPeel(): void {
    if (!this.peelVehicle || !this.stripSets.has(this.peelVehicle)) return;
    const strip = this.stripSets.get(this.peelVehicle)!.strips[this.peelIndex];
    if (!strip) return;
    const amt = this.peelDead ? 1 : 0.55 + 0.45 * Math.sin(this.t * 7);
    strip.mesh.material = this.peelMat;
    strip.mesh.position.set(
      strip.base.x + (strip.side !== 0 ? strip.side * 0.16 * amt : 0),
      strip.base.y + 0.06 * amt,
      strip.base.z + (strip.side === 0 ? -0.16 * amt : 0),
    );
    strip.mesh.rotation.set(0, strip.rotY, strip.side !== 0 ? strip.side * 0.22 * amt : 0);
    if (strip.side === 0) strip.mesh.rotation.x = 0.22 * amt;
  }

  private clearPeel(): void {
    const v = this.peelVehicle;
    this.peelT = 0; this.peelDead = false; this.peelVehicle = null;
    if (v) this.buildStrips(v);
  }

  private charge(price: number): boolean {
    if (this.game.player.cash < price) { this.game.hud.toast('SHORT ON CASH', `need ${price} dollars`); return false; }
    this.game.bus.emit('cash', { amount: -price, reason: 'window tint studio' });
    return true;
  }

  private buy(v: Vehicle): void {
    const s = this.stateOf(v);
    if (s.tier >= 3) return;
    const price = TIER_PRICES[s.tier];
    if (!this.charge(price)) return;
    s.tier++; s.style = (s.style + 1) % STYLES.length;
    this.save(v, s); this.buildStrips(v);
    this.game.hud.toast('TINT FITTED', `Tier ${s.tier}/3 ${STYLES[s.style].name} on your ${v.spec.name} - ${price} dollars`);
    this.game.shake = Math.max(this.game.shake, 0.02);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: v.position });
    // Peeling edge: 25% per tier. 10 s to re-seat, or it stays peeled.
    if (Math.random() < 0.25 * s.tier) {
      this.peelT = PEEL_SECS; this.peelDead = false; this.peelVehicle = v;
      this.peelIndex = (Math.random() * s.tier) | 0;
      this.applyPeel();
      this.game.hud.toast('TINT EDGE PEELING', 'Hold to re-seat the strip before it lifts');
    }
  }

  private swapStyle(v: Vehicle): void {
    const s = this.stateOf(v);
    if (s.tier <= 0 || !this.charge(PAY.petty)) return;
    s.style = (s.style + 1) % STYLES.length;
    this.save(v, s); this.buildStrips(v);
    this.game.hud.toast('FINISH CHANGED', `Tint now ${STYLES[s.style].name} - ${PAY.petty} dollars`);
  }

  private repair(v: Vehicle): void {
    if (this.peelVehicle !== v) this.peelVehicle = v;
    this.clearPeel();
    this.game.hud.toast('EDGE RE-SEATED', 'Tint film flat again');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: v.position });
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.peelT > 0 || this.peelDead; }

  update(dt: number): void {
    if (this.disposed) return;
    this.t += dt;
    const cam = this.game.gfx.camera.position;
    const nearBay = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = nearBay;
    this.game.frameBlips.push({ x: CX, z: CZ, color: '#22d3ee', size: 8 });

    if (this.peelT > 0) {
      this.peelT -= dt;
      if (this.peelT <= 0) { this.peelT = 0; this.peelDead = true; this.game.hud.toast('TINT EDGE LIFTED', 'Hold at the bay to re-seat it'); }
      this.applyPeel();
    }

    let stale: Vehicle[] | null = null;
    for (const set of this.stripSets.values()) {
      const v = set.vehicle;
      if (!this.game.vehicles.includes(v) || v.destroyed) (stale ??= []).push(v);
    }
    if (stale) for (const v of stale) this.removeStrips(v);

    // Restore a saved fit (or a ModShop tint) when the player enters their car.
    const pv = this.game.player.vehicle;
    if (pv && pv.driver === 'player' && !pv.destroyed && !this.stripSets.has(pv) && this.stateOf(pv).tier > 0) this.buildStrips(pv);

    if (!pv || pv.driver !== 'player' || this.game.dead || Math.abs(pv.speed) * 3.6 >= 8) { this.setHud(''); return; }
    const interact = (this.game as any).interact;
    if (!interact) return;
    let nearSpot = false;
    for (const spot of this.spots) if ((pv.position.x - spot.x) ** 2 + (pv.position.z - spot.z) ** 2 < 64) nearSpot = true;
    if (!nearSpot) { this.setHud(''); return; }
    const s = this.stateOf(pv);
    if ((this.peelT > 0 || this.peelDead) && this.peelVehicle === pv) {
      interact.offer({ id: 'tint-reseat', x: pv.position.x, y: 1, z: pv.position.z, r: 8, vehicleOk: true, priority: 9, hold: REPAIR_HOLD,
        label: this.peelT > 0 ? `Re-seat peeling tint - ${Math.ceil(this.peelT)} s left` : 'Re-seat lifted tint edge', act: () => this.repair(pv) });
      this.setHud(this.peelT > 0 ? `Tint edge peeling - hold to re-seat (${Math.ceil(this.peelT)} s)` : 'Tint edge lifted - hold to re-seat it');
      return;
    }
    if (s.tier < 3) {
      const next = STYLES[(s.style + 1) % STYLES.length].name;
      interact.offer({ id: 'tint-buy', x: pv.position.x, y: 1, z: pv.position.z, r: 8, vehicleOk: true, priority: 6, hold: 1,
        label: `Fit tint tier ${s.tier + 1} ${next} - ${TIER_PRICES[s.tier]} dollars`, act: () => this.buy(pv) });
      this.setHud(`Tint tier ${s.tier}/3${s.tier ? ` ${STYLES[s.style].name}` : ''} - hold to fit ${next} (${TIER_PRICES[s.tier]} dollars)`);
    } else {
      interact.offer({ id: 'tint-style', x: pv.position.x, y: 1, z: pv.position.z, r: 8, vehicleOk: true, priority: 6, hold: 1,
        label: `Switch tint finish - ${PAY.petty} dollars`, act: () => this.swapStyle(pv) });
      this.setHud(`Tint tier 3 ${STYLES[s.style].name} - hold to switch finish (${PAY.petty} dollars)`);
    }
  }

  debug() {
    let visible = this.group.visible;
    for (const set of this.stripSets.values()) if (set.strips.some((s) => s.mesh.visible)) { visible = true; break; }
    const pv = this.game.player.vehicle;
    return { active: this.stripSets.size > 0 || this.peelT > 0 || this.peelDead, visible,
      tier: pv ? this.stateOf(pv).tier : 0, style: pv ? STYLES[this.stateOf(pv).style].name : 'NONE',
      peeling: this.peelT > 0, lifted: this.peelDead, strips: [...this.stripSets.values()].reduce((a, s) => a + s.strips.length, 0) };
  }

  dispose(): void {
    this.disposed = true;
    for (const v of [...this.stripSets.keys()]) this.removeStrips(v);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).windowTintStudio;
  }
}
