/**
 * S390 — The Jetpack. Six signed rental kiosks around downtown.
 * Press E for 20 dollars (10 real minutes, 90 s of fuel): W throttles the
 * flame, A/D steers, S descends. The pack climbs to 60 m over the ground;
 * land on a hero roof (read live from `city.baseJumpRoofs`, never
 * hardcoded) for a 25 dollar bonus, first time per roof per in-game day.
 * One merged mesh for kiosks and pads, one pack mesh, one Points flame
 * pool — no per-frame allocation, all work skipped when idle and far.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const KIOSKS: ReadonlyArray<readonly [number, number]> = [
  [-41, -14], [224, 100], [388, -60], [-144, 144], [287, 352], [-96, -120], // plazas and parks: one stood on the street x = 82, three inside buildings
];
const COST = 20, RENTAL_S = 600, FUEL_S = 90, MAX_ALT = 60, RANGE = 700, FLAME_N = 300;

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, ry = 0): THREE.BufferGeometry {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class Jetpack implements System {
  private kitGroup = new THREE.Group();
  private pack!: THREE.Mesh;
  private flame!: THREE.Points;
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private active = false;
  private px = 0; private py = 0; private pz = 0;
  private yaw = 0; private vy = 0;
  private fuel = FUEL_S; private timeLeft = 0; private glide = false;
  private roofs = 0;
  private prevTod = -1;
  private paidToday = new Set<string>();
  private roofsCache: Array<{ name: string; x: number; z: number; roofY: number }> = [];
  private roofCacheT = 0;
  private flamePos!: Float32Array; private flameCol!: Float32Array;
  private flameVel = new Float32Array(FLAME_N * 3);
  private flameLife = new Float32Array(FLAME_N); private flameMax = new Float32Array(FLAME_N);
  private flameHead = 0; private spawnAcc = 0;
  /** Follow anchor for the showreel camera: pack position while flying, else the first kiosk. */
  position = new THREE.Vector3(KIOSKS[0][0], 1, KIOSKS[0][1]);

  constructor(private game: Game) {
    (game as any).jetpack = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ff9a1f;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildKit();
    this.buildPack();
    this.buildFlame();
    this.kitGroup.visible = false;
    this.game.gfx.scene.add(this.kitGroup);
    this.game.gfx.scene.add(this.pack);
    this.game.gfx.scene.add(this.flame);
  }

  debug() {
    return {
      active: this.active, visible: this.kitGroup.visible,
      fuel: Math.max(0, Math.round(this.fuel)), fuelMax: FUEL_S,
      roofs: this.roofs, glide: this.glide,
      altitude: this.active ? Math.round(this.py) : 0,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), kiosks: KIOSKS.length,
      x: +this.px.toFixed(1), z: +this.pz.toFixed(1),
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (const [kx, kz] of KIOSKS) {
      const gy = this.ground(kx, kz);
      // Hover pad: disc + glowing ring + corner posts.
      parts.push(part(new THREE.CylinderGeometry(1.7, 1.9, 0.14, 18), kx, gy + 0.07, kz, 0x3a3f4a));
      const ring = new THREE.TorusGeometry(1.55, 0.09, 6, 24); ring.rotateX(-Math.PI / 2);
      parts.push(part(ring, kx, gy + 0.16, kz, 0xff9a1f));
      parts.push(part(new THREE.CylinderGeometry(0.06, 0.06, 0.5, 6), kx - 1.55, gy + 0.25, kz - 1.55, 0xffd23f));
      parts.push(part(new THREE.CylinderGeometry(0.06, 0.06, 0.5, 6), kx + 1.55, gy + 0.25, kz + 1.55, 0xffd23f));
      // Booth: floor, back + side walls, roof, cyan sign, counter.
      const bx = kx + 3.1, bz = kz;
      parts.push(part(new THREE.BoxGeometry(2.6, 0.18, 2.6), bx, gy + 0.09, bz, 0xb8a888));
      parts.push(part(new THREE.BoxGeometry(2.6, 2.4, 0.16), bx, gy + 1.2, bz - 1.22, 0x2456d6));
      parts.push(part(new THREE.BoxGeometry(0.16, 2.4, 2.6), bx - 1.22, gy + 1.2, bz, 0x2456d6));
      parts.push(part(new THREE.BoxGeometry(3.0, 0.22, 3.0), bx, gy + 2.55, bz, 0xff7a1a));
      parts.push(part(new THREE.BoxGeometry(2.4, 0.6, 0.1), bx, gy + 2.25, bz - 1.34, 0x22d8ff));
      parts.push(part(new THREE.BoxGeometry(1.9, 0.95, 0.45), bx, gy + 0.55, bz + 0.6, 0x8a6a42));
      parts.push(part(new THREE.BoxGeometry(0.5, 0.5, 0.5), bx + 0.7, gy + 0.45, bz - 0.7, 0xc9a86a));
      parts.push(part(new THREE.CylinderGeometry(0.12, 0.16, 0.55, 8), bx - 0.7, gy + 0.45, bz - 0.7, 0x9aa2ad));
    }
    const merged = mergeGeometries(parts, false);
    if (merged) {
      const kit = new THREE.Mesh(merged, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.3, side: THREE.DoubleSide }));
      kit.name = 'jetpack-kiosks';
      kit.castShadow = false;
      this.kitGroup.add(kit);
    }
  }

  private buildPack() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.55, 0.75, 0.3), 0, 1.15, 0, 0x3a3f4a));
    parts.push(part(new THREE.CylinderGeometry(0.16, 0.16, 0.72, 8), -0.28, 1.22, 0, 0xff7a1a));
    parts.push(part(new THREE.CylinderGeometry(0.16, 0.16, 0.72, 8), 0.28, 1.22, 0, 0xff7a1a));
    parts.push(part(new THREE.CylinderGeometry(0.09, 0.14, 0.3, 8), 0, 0.68, 0, 0x22262e));
    parts.push(part(new THREE.BoxGeometry(0.5, 0.12, 0.32), 0, 0.86, 0, 0xffd23f));
    const merged = mergeGeometries(parts, false);
    this.pack = new THREE.Mesh(merged ?? new THREE.BoxGeometry(0.5, 0.8, 0.3),
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.6 }));
    this.pack.name = 'jetpack-pack';
    this.pack.visible = false;
    this.pack.castShadow = false;
  }

  private buildFlame() {
    this.flamePos = new Float32Array(FLAME_N * 3);
    this.flameCol = new Float32Array(FLAME_N * 3);
    for (let i = 0; i < FLAME_N; i++) this.flamePos[i * 3 + 1] = -9999;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.flamePos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(this.flameCol, 3).setUsage(THREE.DynamicDrawUsage));
    this.flame = new THREE.Points(geo, new THREE.PointsMaterial({
      size: 2.4, vertexColors: true, transparent: true, opacity: 0.95,
      blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true,
    }));
    this.flame.name = 'jetpack-flame';
    this.flame.frustumCulled = false;
    this.flame.visible = false;
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }
  private setHud(text: string, show: boolean) {
    if (show && text !== this.lastHud) { this.lastHud = text; this.hud.textContent = text; }
    this.hud.style.opacity = show ? '1' : '0';
  }

  private refreshRoofs() {
    this.roofCacheT -= 1;
    if (this.roofCacheT > 0 && this.roofsCache.length) return;
    this.roofCacheT = 120;
    try {
      const r = (this.game.city.baseJumpRoofs ?? []) as Array<{ name: string; x: number; z: number; roofY: number }>;
      if (r.length) this.roofsCache = r;
    } catch { /* keep last cache */ }
  }

  private start() {
    const g = this.game, p = g.player;
    if (p.cash < COST) { g.bus.emit('toast', { big: 'NEED 20 DOLLARS', small: 'A jetpack rental costs 20 dollars' }); return; }
    g.bus.emit('cash', { amount: -COST, reason: 'Jetpack rental' });
    this.active = true; this.glide = false;
    this.px = p.position.x; this.pz = p.position.z;
    this.py = this.ground(this.px, this.pz) + 1.2;
    this.yaw = p.facing; this.vy = 0;
    this.fuel = FUEL_S; this.timeLeft = RENTAL_S; this.roofs = 0;
    p.frozen = true; p.velocity.set(0, 0, 0);
    this.pack.visible = true; this.flame.visible = true;
    g.bus.emit('toast', { big: 'JETPACK UP!', small: 'W flame, A/D steer, S descend. Land on a hero roof for 25 dollars' });
  }

  private end(pay: number, big: string, small: string, landY: number) {
    const g = this.game, p = g.player;
    this.active = false;
    p.frozen = false; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(this.px, landY + 0.1, this.pz));
    p.facing = this.yaw;
    this.pack.visible = false;
    this.flame.visible = false;
    for (let i = 0; i < FLAME_N; i++) { this.flamePos[i * 3 + 1] = -9999; this.flameLife[i] = 0; }
    this.flame.geometry.attributes.position.needsUpdate = true;
    this.hud.style.opacity = '0';
    if (pay > 0) g.bus.emit('cash', { amount: pay, reason: 'Jetpack roof bonus' });
    g.bus.emit('toast', { big, small: small + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private spawnFlame(dt: number, thrusting: boolean) {
    const rate = thrusting ? 130 : 45;
    this.spawnAcc += rate * dt;
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    while (this.spawnAcc >= 1) {
      this.spawnAcc -= 1;
      const i = this.flameHead; this.flameHead = (this.flameHead + 1) % FLAME_N;
      this.flamePos[i * 3] = this.px + (Math.random() - 0.5) * 0.35;
      this.flamePos[i * 3 + 1] = this.py - 0.35;
      this.flamePos[i * 3 + 2] = this.pz + (Math.random() - 0.5) * 0.35;
      this.flameVel[i * 3] = -fx * 1.6 + (Math.random() - 0.5) * 1.6;
      this.flameVel[i * 3 + 1] = -5.5 - Math.random() * 3;
      this.flameVel[i * 3 + 2] = -fz * 1.6 + (Math.random() - 0.5) * 1.6;
      this.flameLife[i] = this.flameMax[i] = 0.4 + Math.random() * 0.35;
      this.flameCol[i * 3] = 1; this.flameCol[i * 3 + 1] = 0.72; this.flameCol[i * 3 + 2] = 0.28;
    }
  }

  private updateFlame(dt: number) {
    let alive = false;
    for (let i = 0; i < FLAME_N; i++) {
      if (this.flameLife[i] <= 0) continue;
      alive = true;
      this.flameLife[i] -= dt;
      const j = i * 3;
      if (this.flameLife[i] <= 0) { this.flamePos[j + 1] = -9999; continue; }
      this.flamePos[j] += this.flameVel[j] * dt;
      this.flamePos[j + 1] += this.flameVel[j + 1] * dt;
      this.flamePos[j + 2] += this.flameVel[j + 2] * dt;
      const k = this.flameLife[i] / this.flameMax[i];
      this.flameCol[j] = 1; this.flameCol[j + 1] = 0.72 * k; this.flameCol[j + 2] = 0.28 * k * k;
    }
    if (alive) {
      this.flame.geometry.attributes.position.needsUpdate = true;
      this.flame.geometry.attributes.color.needsUpdate = true;
    }
  }

  private updateFlight(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (p.vehicle || g.dead || p.health <= 0) { this.end(0, 'PACK STOWED', 'Back on solid ground', this.ground(this.px, this.pz)); return; }
    this.refreshRoofs();
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(0, 'RENTAL OVER', 'Pack returned - refuel at a kiosk', this.ground(this.px, this.pz)); return; }
    const thrust = inp.down('KeyW'), sink = inp.down('KeyS');
    if (!this.glide && this.fuel > 0) {
      this.fuel -= dt * (thrust ? 1 : sink ? 0.5 : 0.35);
      if (this.fuel <= 0) { this.fuel = 0; this.glide = true; g.bus.emit('toast', { big: 'FUEL OUT!', small: 'Gliding now - W for a little lift, S to sink gently' }); }
      const target = thrust ? 9 : sink ? -6 : 0;
      this.vy += (target - this.vy) * Math.min(1, 3.5 * dt);
    } else {
      this.glide = true;
      const target = thrust ? 1.5 : sink ? -4.5 : -2.2;
      this.vy += (target - this.vy) * Math.min(1, 1.2 * dt);
    }
    this.yaw += inp.axis('KeyA', 'KeyD') * 1.6 * dt;
    const speed = 15 + (!this.glide && thrust ? 4 : this.glide ? -2 : 0);
    this.px += Math.sin(this.yaw) * speed * dt;
    this.pz += Math.cos(this.yaw) * speed * dt;
    this.py += this.vy * dt;
    this.px = Math.max(-1600, Math.min(1600, this.px));
    this.pz = Math.max(-1600, Math.min(1600, this.pz));
    const gy = this.ground(this.px, this.pz);
    if (this.py > gy + MAX_ALT) { this.py = gy + MAX_ALT; this.vy = Math.min(this.vy, 0); }
    // Hero roof landing (checked before ground so a tower top wins).
    if (this.vy <= 1.5) {
      for (const r of this.roofsCache) {
        if (this.py <= r.roofY + 1.0 && this.py >= r.roofY - 2.5 && Math.hypot(this.px - r.x, this.pz - r.z) <= 13) {
          this.roofs++;
          if (!this.paidToday.has(r.name)) {
            this.paidToday.add(r.name);
            g.shake += 0.02;
            this.end(25, `ROOF BONUS — ${r.name.toUpperCase()}`, 'First roof landing today', r.roofY);
          } else {
            this.end(0, 'ROOF LANDING', `${r.name} - bonus already claimed today`, r.roofY);
          }
          return;
        }
      }
    }
    if (this.py - gy <= 0.9 && this.vy <= 1.5) {
      this.end(0, this.glide ? 'GLIDE LANDING' : 'LANDED', `${this.roofs} roof landing${this.roofs === 1 ? '' : 's'} this trip`, gy);
      return;
    }
    p.teleport(new THREE.Vector3(this.px, this.py, this.pz));
    p.facing = this.yaw;
    this.pack.position.set(this.px, this.py, this.pz);
    this.pack.rotation.y = this.yaw;
    this.position.set(this.px, this.py, this.pz);
    this.spawnFlame(dt, !this.glide && thrust);
    this.updateFlame(dt);
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      this.setHud(`JETPACK  ${this.glide ? 'GLIDE' : `FUEL ${Math.round(this.fuel)} s`}  ·  ALT ${Math.max(0, Math.round(this.py - gy))} m  ·  ROOFS ${this.roofs}\nW flame · A/D steer · S descend`, true);
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const tod = g.gfx.timeOfDay;
    if (this.prevTod >= 0 && tod < this.prevTod - 12) { this.prevTod = tod; this.paidToday.clear(); }
    else this.prevTod = tod;
    if (this.active) { this.updateFlight(dt); return; }
    let nearest = Infinity;
    for (const [kx, kz] of KIOSKS) nearest = Math.min(nearest, Math.hypot(p.x - kx, p.z - kz));
    const near = nearest <= RANGE;
    if (this.kitGroup.visible !== near) this.kitGroup.visible = near;
    if (!near || g.player.vehicle || g.dead) { this.setHint(''); return; }
    if (nearest <= 150 && g.frameBlips.length < 200) {
      const [kx, kz] = KIOSKS.reduce((a, b) => Math.hypot(p.x - a[0], p.z - a[1]) <= Math.hypot(p.x - b[0], p.z - b[1]) ? a : b);
      g.frameBlips.push({ x: kx, z: kz, color: '#ffb02e', size: 1.2 });
    }
    if (nearest < 3.5) {
      this.setHint('E — Jetpack rental (20 dollars, 10 minutes)');
      if (g.input.pressed('KeyE')) this.start();
    } else this.setHint('');
  }
}
