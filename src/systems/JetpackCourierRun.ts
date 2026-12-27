/**
 * S829 Jetpack Courier Run - drop, zip, deliver, repeat.
 * Rooftop depot on the z = 164 pavement at (123, 153) (old (82, 205) was on street x = 82), 09:00-19:00. A hold-free offer starts a
 * 4-minute run: 5 blipped drop roofs in order (city.baseJumpRoofs, the only
 * roofs the Jetpack can land on), hold 1 s to deliver each for PAY.petty,
 * finishing pays PAY.gig. A 35% wind shear per roof needs a 1 s correction
 * hold or the drop is lost when its window closes; a 20% express parcel
 * pays double. Builds on Jetpack (debug: active/fuel, `?.`) and
 * CourierNetwork (debug: deliveries/run, `?.`).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 123, CZ = 153; // old (82, 205) was on street x = 82; now on the z = 164 pavement, neon district
const RUN_S = 240, GOAL = 5, OPEN_H = 9, CLOSE_H = 19, NEAR = 600, WIND_P = 0.35, EXPRESS_P = 0.2, WIND_WINDOW = 20;
const FALLBACK: { x: number; z: number }[] = [
  { x: 93, z: 222 }, { x: 152, z: 205 }, { x: 123, z: 93 }, { x: 93, z: 93 }, { x: 205, z: 93 },
];

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, ry = 0): THREE.BufferGeometry {
  if (ry) g.rotateY(ry); g.translate(x, y, z); return tint(flat(g), hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  return part(new THREE.BoxGeometry(w, h, d), x, y, z, hex, ry);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10) {
  return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, hex);
}

interface Drop { name: string; x: number; y: number; z: number; fallback: boolean; express: boolean; wind: boolean; }
interface JetpackDebug { active?: boolean; fuel?: number }
interface CourierDebug { deliveries?: number; run?: unknown }

export class JetpackCourierRun implements System {
  static anchor = { x: CX, z: CZ, r: 30 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private drops: Drop[] = [];
  private idx = 0;
  private delivered = 0;
  private timeLeft = 0;
  private wind = false;
  private windT = 0;
  private sawWind = false;
  private runs = 0;
  private hubRing!: InstHandle;
  private dropRing!: InstHandle;
  private parcel!: THREE.Mesh;
  private beaconMat = mats.unique({ color: 0x222222, emissive: 0xff9a1f, emissiveIntensity: 1 });
  private beacon!: THREE.Mesh;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb02e', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private peds: CharacterModel[] = [];
  private floatParcel: THREE.Group | null = null;

  constructor(private game: Game) {
    (game as any).jetpackCourierRun = this;
    this.group.name = 'jetpack-courier-run';
    game.gfx.scene.add(this.group);
    this.buildDepot();
    this.buildPeds();
    const gy = this.ground(CX, CZ);
    this.hubRing = inst.add('ring', { x: CX, y: gy + 0.06, z: CZ, scale: 4, color: 0xffb02e, owner: this.group });
    this.dropRing = inst.add('ring', { x: CX, y: gy + 0.06, z: CZ, scale: 3.5, color: 0xffd23f, owner: this.group, visible: false });
    this.parcel = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.55, 0.7), mats.std({ color: 0xb98a4e, roughness: 0.8 }));
    this.parcel.castShadow = false; this.parcel.visible = false; this.group.add(this.parcel);
    this.beacon = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1.1, 0.5), this.beaconMat);
    this.beacon.castShadow = false; this.beacon.visible = false; this.group.add(this.beacon);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.active; }
  private inHours() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }
  private jetpack(): JetpackDebug | undefined { return this.game.feature<{ debug?: () => JetpackDebug }>('Jetpack')?.debug?.(); }
  private courier(): CourierDebug | undefined { return this.game.feature<{ debug?: () => CourierDebug }>('CourierNetwork')?.debug?.(); }

  private buildDepot() {
    const gy = this.ground(CX, CZ);
    const parts: THREE.BufferGeometry[] = [];
    // Dark green pigeon-hole counter with brown parcels and string.
    parts.push(box(3.2, 0.9, 0.8, 0x3f5a47, CX - 1.6, gy + 0.45, CZ - 1.2));
    parts.push(box(3.4, 0.07, 0.9, 0x6b4a33, CX - 1.6, gy + 0.92, CZ - 1.2));
    for (let r = 0; r < 2; r++) for (let i = 0; i < 4; i++) {
      parts.push(box(0.62, 0.3, 0.1, 0x2e4436, CX - 3.0 + i * 0.78, gy + 0.35 + r * 0.42, CZ - 0.78));
      parts.push(box(0.55, 0.26, 0.08, 0x8a6a45, CX - 3.0 + i * 0.78, gy + 0.35 + r * 0.42, CZ - 0.72, 0.15 * (i % 2 ? 1 : -1)));
      parts.push(box(0.55, 0.04, 0.02, 0xefe4cc, CX - 3.0 + i * 0.78, gy + 0.35 + r * 0.42, CZ - 0.66));
    }
    // Tailor's dummy: wooden torso, leather straps.
    parts.push(cyl(0.28, 0.34, 1.15, 0x6b4a33, CX + 1.4, gy + 0.58, CZ - 1.2));
    parts.push(cyl(0.16, 0.16, 0.12, 0x8a6a45, CX + 1.4, gy + 1.2, CZ - 1.2));
    parts.push(box(0.55, 0.06, 0.05, 0x8a5a2e, CX + 1.4, gy + 0.85, CZ - 0.88));
    parts.push(box(0.55, 0.06, 0.05, 0x8a5a2e, CX + 1.4, gy + 0.55, CZ - 0.88));
    // Silver back rocket: two rounded tanks, brass valves, two nozzles, 1.2 m high.
    for (const dx of [-0.22, 0.22]) {
      parts.push(cyl(0.16, 0.16, 0.8, 0xc8ccd2, CX + 1.4 + dx, gy + 0.65, CZ - 1.42));
      parts.push(part(new THREE.SphereGeometry(0.16, 12, 8), CX + 1.4 + dx, gy + 1.06, CZ - 1.42, 0xc8ccd2));
      parts.push(cyl(0.05, 0.05, 0.14, 0xb8924e, CX + 1.4 + dx, gy + 1.18, CZ - 1.42));
      parts.push(part(new THREE.ConeGeometry(0.12, 0.28, 10), CX + 1.4 + dx, gy + 0.14, CZ - 1.42, 0x5a5e64));
      const noz = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), this.beaconMat);
      noz.position.set(CX + 1.4 + dx, 0.08, CZ - 1.42); noz.castShadow = false; this.group.add(noz);
    }
    parts.push(box(0.6, 0.06, 0.06, 0xb8924e, CX + 1.4, gy + 0.98, CZ - 1.3)); // valve bar
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.45 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // One parcel with a tiny parachute, floating over the counter (animated in update).
    const fp = new THREE.Group(); fp.position.set(CX - 1.6, gy + 1.35, CZ - 1.2); this.group.add(fp);
    const pkg = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.35, 0.45), mats.std({ color: 0x8a6a45, roughness: 0.85 }));
    pkg.castShadow = false; fp.add(pkg);
    const canopy = new THREE.Mesh(new THREE.SphereGeometry(0.42, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), mats.std({ color: 0xd9705a, roughness: 0.8, side: THREE.DoubleSide }));
    canopy.scale.set(1, 0.55, 1); canopy.position.y = 0.45; canopy.castShadow = false; fp.add(canopy);
    for (const dx of [-0.32, 0.32]) { const line = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.45, 0.015), mats.std({ color: 0xefe4cc })); line.position.set(dx, 0.22, 0); line.rotation.z = dx > 0 ? -0.15 : 0.15; fp.add(line); }
    this.floatParcel = fp;
  }

  private buildPeds() {
    for (let i = 0; i < 2; i++) {
      try {
        const m = new CharacterModel(MODELS[i ? 'woman' : 'man']);
        m.applyLook(randomLook('worker', i === 1, () => 0.3 + i * 0.2));
        const gy = this.ground(CX - 1.6 + i * 3.2, CZ + 1.4);
        m.object.position.set(CX - 1.6 + i * 3.2, gy, CZ + 1.4);
        m.object.rotation.y = i ? Math.PI : 0;
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.group.add(m.object);
        this.peds.push(m);
      } catch { /* peds are dressing only */ }
    }
  }

  private pickDrops(): Drop[] {
    const roofs: { name: string; x: number; z: number; roofY: number }[] = [];
    try {
      for (const r of (this.game.city.baseJumpRoofs ?? []))
        if (r && Number.isFinite(r.x) && Number.isFinite(r.z) && Number.isFinite(r.roofY)) roofs.push(r);
    } catch { /* fall back below */ }
    roofs.sort((a, b) => (a.x - CX) ** 2 + (a.z - CZ) ** 2 - ((b.x - CX) ** 2 + (b.z - CZ) ** 2));
    const out: Drop[] = roofs.slice(0, GOAL).map((r) => ({ name: r.name || 'roof', x: r.x, y: r.roofY, z: r.z, fallback: false, express: Math.random() < EXPRESS_P, wind: false }));
    for (const f of FALLBACK) {
      if (out.length >= GOAL) break;
      out.push({ name: 'depot stand', x: f.x, y: this.ground(f.x, f.z), z: f.z, fallback: true, express: Math.random() < EXPRESS_P, wind: false });
    }
    for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
    return out;
  }

  private armDrop() {
    const d = this.drops[this.idx]; if (!d) return;
    d.wind = Math.random() < WIND_P || (!this.sawWind && this.idx >= 3);
    if (d.wind) { this.sawWind = true; this.wind = true; this.windT = WIND_WINDOW; }
    else this.wind = false;
    if (d.wind) this.game.hud.toast('WIND SHEAR!', `${d.name} - hold to correct the line before the parcel is lost`);
  }

  private startRun() {
    if (this.active || this.game.dead || this.game.player.vehicle || !this.inHours()) return;
    this.drops = this.pickDrops();
    if (this.drops.length < GOAL) { this.game.hud.toast('NO DROP ROOFS', 'Try again in a moment'); return; }
    this.idx = 0; this.delivered = 0; this.timeLeft = RUN_S; this.active = true; this.sawWind = false; this.runs++;
    this.armDrop();
    const jp = this.jetpack();
    const net = this.courier();
    this.game.bus.emit('mission', { kind: 'start', id: 'jetpack-courier-run', text: 'Jetpack courier run: deliver 5 roof parcels' });
    this.game.hud.toast('COURIER RUN', jp?.active
      ? `Pack live, fuel ${Math.round(jp.fuel ?? 0)}s - ${GOAL} roofs, finish pays ${PAY.gig} dollars`
      : `Rent a jetpack at a kiosk to reach the roofs - finish pays ${PAY.gig} dollars${net?.deliveries != null ? ` - network: ${net.deliveries} deliveries` : ''}`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
  }

  private endRun(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.wind = false;
    this.dropRing.setVisible(false); this.parcel.visible = false; this.beacon.visible = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'jetpack-courier-run' });
    this.game.hud.toast(ok ? 'RUN COMPLETE' : 'RUN OVER', ok ? `All ${GOAL} delivered - bonus banked` : `${this.delivered}/${GOAL} delivered before the clock ran out`);
    this.setHud('');
  }

  private advance() {
    this.idx++;
    if (this.idx >= this.drops.length) {
      if (this.delivered >= GOAL) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'jetpack courier run bonus' });
        this.game.hud.toast('GIG BANKED', `Run complete - +${PAY.gig} dollars`);
        this.endRun(true);
      } else {
        this.game.hud.toast('RUN SHORT', `${this.delivered}/${GOAL} delivered - no gig payout`);
        this.endRun(false);
      }
      return;
    }
    this.armDrop();
  }

  private deliver() {
    const d = this.drops[this.idx]; if (!d || this.wind) return;
    this.delivered++;
    const pay = d.express ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: d.express ? 'express jetpack delivery' : 'jetpack roof delivery' });
    this.game.hud.toast(d.express ? 'EXPRESS DELIVERED!' : 'DELIVERED', `${this.delivered}/${GOAL} - ${d.name} +${pay} dollars`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4 });
    this.advance();
  }

  private correctWind() {
    const d = this.drops[this.idx]; if (!d || !this.wind) return;
    this.wind = false;
    this.game.hud.toast('LINE CORRECTED', `${d.name} - deliver when ready`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/jump_001.ogg', { volume: 0.35 });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private nearDrop(d: Drop, p: THREE.Vector3) {
    const horiz = (p.x - d.x) ** 2 + (p.z - d.z) ** 2 < 81;
    return horiz && (d.fallback || Math.abs(p.y - d.y) < 10);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const d2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.group.visible = d2 < NEAR * NEAR;
    if (d2 > NEAR * NEAR) { this.setHud(''); this.dropRing.setVisible(false); return; }
    if (this.floatParcel) this.floatParcel.position.y = 1.35 + Math.sin(this.game.time * 1.4) * 0.25; // ground y 0 here
    this.hubRing.setColor(this.inHours() ? 0xffb02e : 0x888888);
    const p = this.game.player.position;

    if (!this.active) {
      if (this.inHours() && !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'jetpack-courier-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Start jetpack courier run - ${GOAL} roof drops, finish pays ${PAY.gig} dollars`,
          act: () => this.startRun(),
        });
      } else if (!this.inHours() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 3600) {
        this.setHud(`Jetpack Courier Run - open ${OPEN_H}:00-${CLOSE_H}:00 - rent a jetpack at a kiosk`);
      } else this.setHud('');
      this.hubRing.setVisible(false);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.inHours() ? '#ffb02e' : '#888888';
      this.game.frameBlips.push(this.blip);
      for (const ped of this.peds) if (d2 < 120 * 120) ped.update(dt);
      return;
    }

    if (this.game.dead) { this.endRun(false); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRun(false); return; }
    if (this.wind) {
      this.windT -= dt;
      if (this.windT <= 0) {
        const d = this.drops[this.idx];
        this.game.hud.toast('DROP LOST', `Wind shear took ${d?.name ?? 'the parcel'} - next roof`);
        this.wind = false;
        this.advance();
        if (!this.active) return;
      }
    }
    const cur = this.drops[this.idx];
    if (!cur) return;
    this.hubRing.setVisible(true);
    this.blip.x = cur.x; this.blip.z = cur.z; this.blip.color = cur.express ? '#ff9d2e' : '#ffd23f';
    this.game.frameBlips.push(this.blip);
    this.dropRing.set(cur.x, cur.y + 0.06, cur.z, 3.5);
    this.dropRing.setColor(this.wind ? 0xff5544 : cur.express ? 0xff9d2e : 0xffd23f);
    this.dropRing.setVisible(true);
    this.parcel.visible = true;
    this.parcel.position.set(cur.x, cur.y + 0.4 + Math.sin(this.game.time * 2) * 0.08, cur.z);
    this.beacon.visible = true;
    this.beacon.position.set(cur.x, cur.y + 1.4, cur.z);
    this.beaconMat.emissiveIntensity = this.wind ? 2 + Math.sin(this.game.time * 10) : 0.8 + Math.sin(this.game.time * 3) * 0.3;

    if (!this.game.player.vehicle && this.nearDrop(cur, p)) {
      if (this.wind) {
        (this.game as any).interact?.offer({
          id: 'jetpack-courier-wind', x: cur.x, y: cur.y + 1, z: cur.z, r: 9, priority: 5, hold: 1,
          label: `Correct wind shear on ${cur.name} - ${Math.ceil(this.windT)}s or lose the drop`, act: () => this.correctWind(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'jetpack-courier-deliver', x: cur.x, y: cur.y + 1, z: cur.z, r: 9, priority: 5, hold: 1,
          label: cur.express ? `Deliver express parcel to ${cur.name} ${this.idx + 1}/${GOAL} - pays ${PAY.petty * 2} dollars` : `Deliver parcel to ${cur.name} ${this.idx + 1}/${GOAL} - pays ${PAY.petty} dollars`,
          act: () => this.deliver(),
        });
      }
    }
    const jp = this.jetpack();
    this.setHud(`JETPACK COURIER  ${Math.ceil(this.timeLeft)}s  delivered ${this.delivered}/${GOAL}${cur.express ? '  EXPRESS' : ''}${this.wind ? `  WIND SHEAR ${Math.ceil(this.windT)}s` : ''}${jp?.active ? `  PACK FUEL ${Math.round(jp.fuel ?? 0)}s` : '  RENT A JETPACK AT A KIOSK'}`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, delivered: this.delivered, of: GOAL, timeLeft: Math.max(0, Math.round(this.timeLeft)), wind: this.wind, inHours: this.inHours(), runs: this.runs };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.hubRing.remove();
    this.dropRing.remove();
    this.parcel.geometry.dispose();
    this.beacon.geometry.dispose();
    this.beaconMat.dispose();
    for (const ped of this.peds) { this.group.remove(ped.object); }
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m !== this.parcel && m !== this.beacon) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).jetpackCourierRun;
  }
}
