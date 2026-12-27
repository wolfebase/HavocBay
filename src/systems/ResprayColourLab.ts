/**
 * S779 [E3] Respray Colour Lab - paint it loud, keep it legal.
 * Extends Dealership (verified: its bay constants X=6.4/Z=-41, paint map and
 * cyclePaint are private, so there is no public bay/price API to call - this
 * file uses the (95, 124) pavement respray bay fallback and never touches dealer data)
 * and ModShop (verified: engine/brakes/tyres/armour/glow/tint/plate live in
 * profile 'garage' + v.userData.mods; read only with ?., never duplicated).
 * In your own nearly-stopped car at the bay, hold to buy paint tiers for
 * PAY.petty / PAY.job / PAY.gig. Each tier repaints the body (bodyMat, a
 * per-vehicle material) and adds a visible strip (<=3 meshes, children of
 * vehicle.mesh so syncMesh carries them), cycling neon -> pearl -> matte.
 * At max tier a PAY.petty swap repaints the finish. A drip rolls (25% per
 * tier): hold 1 s to wipe it before the 10 s timer runs out, or it stays.
 * Persisted per vehicle kind in profile 'respray'.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 94, CZ = 123; // at rest: only a SPRAY sign + one ring here; door fan at x 93.6, z 119..124.5
const FX = 93.6, FZ = 121.75; // door fan centre on the pavement east of street x=82
const DOOR_COLOURS = [0xefe4cc, 0xd9a441, 0xc98a2e, 0xd9705a, 0x8d4f3f, 0x6b3a5e, 0x4a6a8a, 0x4f9a94, 0x3f5a47, 0x8a5a2e, 0x5e4a6b, 0x2f4f3e];
const NEAR = 300;
const TIER_PRICES = [PAY.petty, PAY.job, PAY.gig];
const TIER_COLOURS = [0xff2e88, 0xff7a1a, 0x22d3ee];
const FINISHES = [
  { name: 'NEON', roughness: 0.25, metalness: 0.6, emissive: 0xffffff, emissiveIntensity: 0.55 },
  { name: 'PEARL', roughness: 0.12, metalness: 0.35, emissive: 0x000000, emissiveIntensity: 0 },
  { name: 'MATTE', roughness: 0.85, metalness: 0.1, emissive: 0x000000, emissiveIntensity: 0 },
];
const DRIP_SECS = 10;
const WIPE_HOLD = 1;

interface ResprayState { tier: number; finish: number; }
interface Strip { mesh: THREE.Mesh; base: THREE.Vector3; rotY: number; side: -1 | 0 | 1; }
interface StripSet { vehicle: Vehicle; strips: Strip[]; }

export class ResprayColourLab implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private stripSets = new Map<Vehicle, StripSet>();
  private stripMats = new Map<string, THREE.MeshStandardMaterial>();
  private dripMesh: THREE.Mesh | null = null;
  private dripGeo = new THREE.SphereGeometry(0.09, 10, 8);
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private runGroup = new THREE.Group(); // slate bay slab / posts / beams: run only
  private stripGlow: THREE.Mesh | null = null;
  private stripMatGlow = mats.uniqueBasic({ color: 0xffc27a, transparent: true, opacity: 0.9 });
  private disposed = false;
  private dripT = 0;
  private dripDead = false;
  private dripVehicle: Vehicle | null = null;
  private t = 0;

  constructor(private game: Game) {
    (game as any).resprayColourLab = this;
    this.group.name = 'respray-colour-lab';
    this.runGroup.name = 'respray-run-only'; this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.buildBay();
    // At rest: one SPRAY sign and one ring (diameter 2.8 m) on the pavement at (94, 123). Nothing else.
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: -Math.PI / 2, text: 'SPRAY', color: 0xff2e88 });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.4, color: 0xffc27a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffb3d9;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildBay(): void {
    const tint = (g: THREE.BufferGeometry, hex: number) => {
      const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
    };
    const box = (list: THREE.BufferGeometry[], w: number, h: number, d: number, hex: number, x: number, y: number, z: number, ry = 0, rx = 0) => {
      const g = new THREE.BoxGeometry(w, h, d); if (ry) g.rotateY(ry); if (rx) g.rotateX(rx); g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
    };
    const cyl = (list: THREE.BufferGeometry[], rt: number, rb: number, h: number, hex: number, x: number, y: number, z: number) => {
      const g = new THREE.CylinderGeometry(rt, rb, h, 10); g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
    };
    // Run-only slate bay: slab, floor, posts, beams. Narrow (5.4 m) so it stays east of the road edge x=91.
    const run: THREE.BufferGeometry[] = [];
    box(run, 5.4, 0.18, 7.4, 0x4a525c, CX, 0.09, CZ);
    box(run, 5, 0.1, 7, 0x5a646d, CX, 0.22, CZ);
    box(run, 5.6, 0.25, 0.25, 0x6a747e, CX, 3.9, CZ - 3.5);
    box(run, 5.6, 0.25, 0.25, 0x6a747e, CX, 3.9, CZ + 3.5);
    for (const dx of [-2.6, 2.6]) for (const dz of [-3.5, 3.5]) box(run, 0.25, 3.9, 0.25, 0x4a525c, CX + dx, 1.95, CZ + dz);
    const runGeo = mergeGeometries(run, false); run.forEach((g) => g.dispose());
    if (runGeo) { const m = new THREE.Mesh(runGeo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.2 })); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.runGroup.add(m); }
    // The fan: twelve real-size doors on edge, fanned along the pavement, facing the road.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 12; i++) {
      const z = 119 + (i / 11) * 5.5, ang = -0.55 + (i / 11) * 1.1, x = FX + Math.sin(ang) * 0.35 + 0.15;
      box(parts, 1.02, 1.22, 0.07, DOOR_COLOURS[i], x, 0.62, z, ang);                       // door skin
      box(parts, 0.78, 0.52, 0.05, 0xd8e6e8, x - Math.sin(ang) * 0.05, 0.94, z - Math.cos(ang) * 0.05, ang); // window
      box(parts, 0.84, 0.56, 0.03, 0x8c9096, x + Math.sin(ang) * 0.03, 0.94, z + Math.cos(ang) * 0.03, ang); // frame lip
      box(parts, 0.22, 0.05, 0.06, 0xdfe4e8, x - Math.sin(ang) * 0.06, 0.58, z - Math.cos(ang) * 0.06, ang); // chrome handle
      box(parts, 0.9, 0.08, 0.1, 0x6b4a33, x, 0.04, z, ang);                                   // sill
    }
    // Bench with brass spray gun and colour tins.
    box(parts, 1.9, 0.08, 0.5, 0x6b4a33, FX, 0.46, 117.9);
    box(parts, 0.08, 0.46, 0.45, 0x4a3826, FX - 0.85, 0.23, 117.9);
    box(parts, 0.08, 0.46, 0.45, 0x4a3826, FX + 0.85, 0.23, 117.9);
    box(parts, 0.1, 0.28, 0.08, 0xb8924e, FX - 0.55, 0.62, 117.9, 0.4); // spray gun body
    box(parts, 0.16, 0.05, 0.05, 0xb8924e, FX - 0.48, 0.7, 117.9, 0.4);  // nozzle
    for (let i = 0; i < 6; i++) cyl(parts, 0.07, 0.07, 0.14, DOOR_COLOURS[(i * 2) % 12], FX - 0.3 + i * 0.16, 0.57, 118.1);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) { const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.35 })); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.runGroup.add(m); }
    // Warm strip along the floor in front of the fan (night only, run only).
    this.stripGlow = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.07, 5.6), this.stripMatGlow);
    this.stripGlow.position.set(FX - 0.85, 0.07, FZ); this.stripGlow.castShadow = false; this.stripGlow.visible = false;
    this.runGroup.add(this.stripGlow);
  }

  private modShopGlow(v: Vehicle): number {
    const saved = (this.game as any).profile?.get?.('garage', v.kind, null) as { glow?: unknown } | null;
    if (saved && typeof saved.glow === 'number') return saved.glow;
    const live = v.userData.mods as { glow?: unknown } | undefined;
    return live && typeof live.glow === 'number' ? live.glow : -1;
  }

  private stateOf(v: Vehicle): ResprayState {
    const saved = (this.game as any).profile?.get?.('respray', v.kind, null) as ResprayState | null;
    if (saved && typeof saved.tier === 'number')
      return { tier: Math.min(3, Math.max(0, saved.tier | 0)), finish: ((saved.finish | 0) % 3 + 3) % 3 };
    const live = v.userData.respray as ResprayState | undefined;
    if (live) return { tier: Math.min(3, Math.max(0, live.tier | 0)), finish: ((live.finish | 0) % 3 + 3) % 3 };
    return { tier: 0, finish: 0 };
  }

  private save(v: Vehicle, s: ResprayState): void {
    v.userData.respray = { ...s };
    (this.game as any).profile?.set?.('respray', v.kind, { ...s });
  }

  private stripMat(tier: number, finish: number): THREE.MeshStandardMaterial {
    const key = `${tier}:${finish}`;
    let m = this.stripMats.get(key);
    if (!m) {
      const f = FINISHES[finish];
      m = mats.std({ color: TIER_COLOURS[tier], roughness: f.roughness, metalness: f.metalness, emissive: f.emissive, emissiveIntensity: f.emissiveIntensity });
      this.stripMats.set(key, m);
    }
    return m;
  }

  private paintBody(v: Vehicle, s: ResprayState): void {
    if (s.tier <= 0 || v.spec.fixedPaint) return;
    try { v.bodyMat.color.set(TIER_COLOURS[s.tier - 1]); } catch { /* paint material swapped mid-load */ }
  }

  private removeStrips(v: Vehicle): void {
    const set = this.stripSets.get(v);
    if (!set) return;
    for (const s of set.strips) { s.mesh.parent?.remove(s.mesh); s.mesh.geometry.dispose(); }
    this.stripSets.delete(v);
  }

  private buildStrips(v: Vehicle): void {
    this.removeStrips(v);
    const s = this.stateOf(v);
    if (s.tier <= 0 || !v.mesh) return;
    const sp = v.spec, y = sp.cy + sp.hy * 0.15, mat = this.stripMat(s.tier - 1, s.finish);
    const strips: Strip[] = [];
    const add = (w: number, h: number, d: number, x: number, yy: number, z: number, side: -1 | 0 | 1) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      mesh.userData.noBatch = true; mesh.castShadow = false;
      mesh.position.set(x, yy, z);
      v.mesh.add(mesh);
      strips.push({ mesh, base: new THREE.Vector3(x, yy, z), rotY: 0, side });
    };
    add(0.07, 0.18, sp.hz * 2 * 0.85, -sp.hx - 0.04, y, sp.cz, -1);
    if (s.tier >= 2) add(0.07, 0.18, sp.hz * 2 * 0.85, sp.hx + 0.04, y, sp.cz, 1);
    if (s.tier >= 3) add(sp.hx * 2 * 0.7, 0.07, sp.hz * 2 * 0.7, 0, sp.cy + sp.hy + 0.04, sp.cz, 0);
    this.stripSets.set(v, { vehicle: v, strips });
    this.paintBody(v, s);
  }

  private applyDrip(): void {
    if (!this.dripVehicle || !this.stripSets.has(this.dripVehicle) || !this.dripMesh) return;
    const strip = this.stripSets.get(this.dripVehicle)!.strips[0];
    if (!strip) return;
    const amt = this.dripDead ? 1 : 0.6 + 0.4 * Math.sin(this.t * 6);
    this.dripMesh.position.set(strip.base.x + (strip.side !== 0 ? strip.side * 0.08 * amt : 0), strip.base.y - 0.28 * amt, strip.base.z);
  }

  private clearDrip(): void {
    this.dripT = 0; this.dripDead = false; this.dripVehicle = null;
    if (this.dripMesh) { this.dripMesh.parent?.remove(this.dripMesh); this.dripMesh = null; }
  }

  private charge(price: number): boolean {
    if (this.game.player.cash < price) { this.game.hud.toast('SHORT ON CASH', `need ${price} dollars`); return false; }
    this.game.bus.emit('cash', { amount: -price, reason: 'respray colour lab' });
    return true;
  }

  private buy(v: Vehicle): void {
    const s = this.stateOf(v);
    if (s.tier >= 3) return;
    const price = TIER_PRICES[s.tier];
    if (!this.charge(price)) return;
    s.tier++; s.finish = (s.finish + 1) % FINISHES.length;
    this.save(v, s); this.buildStrips(v);
    this.game.hud.toast('RESPRAY FITTED', `Tier ${s.tier}/3 ${FINISHES[s.finish].name} on your ${v.spec.name} - ${price} dollars`);
    this.game.shake = Math.max(this.game.shake, 0.02);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: v.position });
    if (Math.random() < 0.25 * s.tier) {
      this.clearDrip();
      this.dripT = DRIP_SECS; this.dripDead = false; this.dripVehicle = v;
      this.dripMesh = new THREE.Mesh(this.dripGeo, mats.basic({ color: 0xff2e88 }));
      this.dripMesh.userData.noBatch = true; this.dripMesh.castShadow = false;
      v.mesh.add(this.dripMesh);
      this.applyDrip();
      this.game.hud.toast('PAINT DRIP!', 'Hold to wipe the drip before it runs');
    }
  }

  private swapFinish(v: Vehicle): void {
    const s = this.stateOf(v);
    if (s.tier <= 0 || !this.charge(PAY.petty)) return;
    s.finish = (s.finish + 1) % FINISHES.length;
    this.save(v, s); this.buildStrips(v);
    this.game.hud.toast('FINISH CHANGED', `${FINISHES[s.finish].name} paint - ${PAY.petty} dollars`);
  }

  private wipe(v: Vehicle): void {
    if (this.dripVehicle !== v) this.dripVehicle = v;
    this.clearDrip();
    this.game.hud.toast('DRIP WIPED', 'Clean paint, no run in the finish');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: v.position });
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.dripT > 0 || this.dripDead; }

  update(dt: number): void {
    if (this.disposed) return;
    this.t += dt;
    const cam = this.game.gfx.camera.position;
    this.group.visible = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    const pv0 = this.game.player.vehicle;
    this.runGroup.visible = !!pv0 && pv0.driver === 'player' && !pv0.destroyed && Math.abs(pv0.speed) * 3.6 < 8 && (pv0.position.x - CX) ** 2 + (pv0.position.z - CZ) ** 2 < 100;
    if (this.stripGlow) this.stripGlow.visible = this.game.gfx.timeOfDay >= 18 || this.game.gfx.timeOfDay < 7; // parent runGroup gates the run
    this.game.frameBlips.push({ x: FX, z: FZ, color: '#ffc27a', size: 8 });

    if (this.dripT > 0) {
      this.dripT -= dt;
      if (this.dripT <= 0) { this.dripT = 0; this.dripDead = true; this.game.hud.toast('DRIP RAN', 'Hold at the bay to wipe it'); }
      this.applyDrip();
    }

    let stale: Vehicle[] | null = null;
    for (const set of this.stripSets.values())
      if (!this.game.vehicles.includes(set.vehicle) || set.vehicle.destroyed) (stale ??= []).push(set.vehicle);
    if (stale) { for (const v of stale) this.removeStrips(v); if (this.dripVehicle && stale.includes(this.dripVehicle)) this.clearDrip(); }

    const pv = this.game.player.vehicle;
    if (pv && pv.driver === 'player' && !pv.destroyed && !this.stripSets.has(pv) && this.stateOf(pv).tier > 0) this.buildStrips(pv);
    if (!pv || pv.driver !== 'player' || this.game.dead || Math.abs(pv.speed) * 3.6 >= 8) { this.setHud(''); return; }
    if ((pv.position.x - CX) ** 2 + (pv.position.z - CZ) ** 2 >= 64) { this.setHud(''); return; }
    const interact = (this.game as any).interact;
    if (!interact) return;
    const s = this.stateOf(pv);
    if ((this.dripT > 0 || this.dripDead) && this.dripVehicle === pv) {
      interact.offer({ id: 'respray-wipe', x: pv.position.x, y: 1, z: pv.position.z, r: 8, vehicleOk: true, priority: 9, hold: WIPE_HOLD,
        label: this.dripT > 0 ? `Wipe paint drip - ${Math.ceil(this.dripT)} s left` : 'Wipe the paint drip', act: () => this.wipe(pv) });
      this.setHud(this.dripT > 0 ? `Paint drip rolling - hold to wipe (${Math.ceil(this.dripT)} s)` : 'Drip ran - hold to wipe it');
      return;
    }
    if (s.tier < 3) {
      const next = FINISHES[(s.finish + 1) % FINISHES.length].name;
      interact.offer({ id: 'respray-buy', x: pv.position.x, y: 1, z: pv.position.z, r: 8, vehicleOk: true, priority: 6, hold: 1,
        label: `Respray tier ${s.tier + 1} ${next} - ${TIER_PRICES[s.tier]} dollars`, act: () => this.buy(pv) });
      this.setHud(`Respray tier ${s.tier}/3${s.tier ? ` ${FINISHES[s.finish].name}` : ''} - hold for ${next} tier ${s.tier + 1} (${TIER_PRICES[s.tier]} dollars)`);
    } else {
      interact.offer({ id: 'respray-finish', x: pv.position.x, y: 1, z: pv.position.z, r: 8, vehicleOk: true, priority: 6, hold: 1,
        label: `Swap finish to ${FINISHES[(s.finish + 1) % 3].name} - ${PAY.petty} dollars`, act: () => this.swapFinish(pv) });
      this.setHud(`Respray tier 3 ${FINISHES[s.finish].name} - hold to swap finish (${PAY.petty} dollars)`);
    }
  }

  debug() {
    const pv = this.game.player.vehicle;
    const s = pv ? this.stateOf(pv) : { tier: 0, finish: 0 };
    return { active: this.stripSets.size > 0 || this.dripT > 0 || this.dripDead, visible: this.group.visible || this.stripSets.size > 0,
      tier: s.tier, finish: FINISHES[s.finish].name, dripping: this.dripT > 0, dripRan: this.dripDead,
      dealership: !!this.game.feature('Dealership'), modShopGlow: pv ? this.modShopGlow(pv) : -1,
      strips: [...this.stripSets.values()].reduce((a, x) => a + x.strips.length, 0) };
  }

  dispose(): void {
    this.disposed = true;
    this.clearDrip();
    for (const v of [...this.stripSets.keys()]) this.removeStrips(v);
    this.ring.remove();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.stripMatGlow.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).resprayColourLab;
  }
}
