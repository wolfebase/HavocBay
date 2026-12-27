/**
 * S919 — Balloon Rooftop Heist. At the balloon park at (118, 176), daytime
 * 10:00-18:00, ride a balloon basket over three blipped rooftops in order,
 * steer with WASD / the tap-stick, hold to snatch a briefcase at each roof
 * (PAY.petty each), and bank PAY.big for clearing all three in 4 minutes.
 * Gusts (30% per roof, seeded by the clock) drift the basket 10 m, and a
 * hard descent onto a roof burns 10 seconds off the clock.
 * IDLE: only the start stays - a tethered striped balloon 3 m across on a rope
 * with its basket at the park (118, 176). The three 13 x 13 x 12 m roof blocks
 * and their briefcases/rings are run only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = 118, CZ = 176; // balloon park on the pavement south of street z=164, 12 m clear of it
const OPEN_H = 10, CLOSE_H = 18;
const HEIST_TIME = 240;
const SPEED = 13;
const ROOFS: { x: number; z: number; label: string }[] = [
  { x: 112, z: 116, label: 'North Roof' },
  { x: 218, z: 122, label: 'East Roof' },
  { x: 128, z: 222, label: 'South Roof' },
];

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
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  p.push(tint(flat(g), hex));
}

export class BalloonRooftopHeist implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // roof blocks, briefcases, rings: run only
  private balloon: THREE.Mesh | null = null;
  private tether: THREE.Mesh | null = null; // tethered striped balloon + wicker basket at the start, all day
  private cases: THREE.Mesh[] = [];
  private roofMeshes: THREE.Mesh[] = [];
  private rings: InstHandle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#b03a2e', size: 8 };
  private disposed = false;
  private active = false;
  private px = CX; private py = 0; private pz = CZ;
  private yaw = 0; private vy = 0;
  private timeLeft = HEIST_TIME;
  private target = 0;
  private roofY: number[] = [];
  private gustDone = false;
  private hardDone = false;
  private gustCd = 0;
  private hudT = 0;

  constructor(private game: Game) {
    (game as any).balloonRooftopHeist = this;
    this.group.name = 'balloon-rooftop-heist';
    this.runGroup.name = 'balloon-rooftop-heist-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.roofY = ROOFS.map((r) => this.ground(r.x, r.z) + 12);
    this.buildPark();
    this.buildTether();
    this.buildBalloon();
    this.buildRoofs();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, target: this.target,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), x: +this.px.toFixed(1), y: +this.py.toFixed(1), z: +this.pz.toFixed(1),
      hours: this.open() ? 'open' : 'closed',
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }
  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private buildPark() {
    // Compact in z: every part stays >= 8.2 m from street z=164 (centre z=176).
    const gy = this.ground(CX, CZ);
    const p: THREE.BufferGeometry[] = [];
    // Hut: grey-green wood, dark roof (no sand disc).
    part(p, new THREE.BoxGeometry(7, 3.2, 0.25), 0x6a7a62, CX - 11, gy + 1.6, CZ - 3);
    part(p, new THREE.BoxGeometry(7, 3.2, 0.25), 0x6a7a62, CX - 11, gy + 1.6, CZ + 3);
    part(p, new THREE.BoxGeometry(0.25, 3.2, 6.25), 0x6a7a62, CX - 14.6, gy + 1.6, CZ);
    part(p, new THREE.BoxGeometry(7.6, 0.25, 6.5), 0x3a3f3a, CX - 11, gy + 3.3, CZ);
    part(p, new THREE.BoxGeometry(5, 0.9, 0.3), 0x1a2a3a, CX - 11, gy + 2.4, CZ + 3.3);
    part(p, new THREE.BoxGeometry(4.4, 0.12, 2.2), 0x8a6a4a, CX - 11, gy + 3.6, CZ + 4.4, 0.35, 0, 0);
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      part(p, new THREE.BoxGeometry(0.16, 1.1, 0.16), 0x3a3f4a, CX + Math.cos(a) * 12.5, gy + 0.55, CZ + Math.sin(a) * 3.6);
    }
    part(p, new THREE.CylinderGeometry(0.09, 0.12, 4.5, 6), 0x8a8f99, CX + 7, gy + 2.25, CZ - 3.2);
    part(p, new THREE.ConeGeometry(0.35, 1.6, 8), 0x6a7a62, CX + 6.1, gy + 4.2, CZ - 3.2, 0, 0, Math.PI / 2);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.2, side: THREE.DoubleSide }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildTether() {
    // All-day start marker: a 3 m striped balloon (centre 9.5 m up, bottom at
    // 8 m) on an 8 m rope over a wicker basket at the park centre.
    const p: THREE.BufferGeometry[] = [];
    const gy = this.ground(CX, CZ);
    const env = new THREE.SphereGeometry(1.5, 20, 14);
    env.translate(CX, gy + 9.5, CZ);
    p.push(tint(flat(env), 0x8a1f26));
    for (const y of [8.6, 9.5, 10.4]) {
      const stripe = new THREE.TorusGeometry(1.48, 0.07, 6, 32);
      stripe.rotateX(Math.PI / 2); stripe.translate(CX, gy + y, CZ);
      p.push(tint(flat(stripe), 0xe8dcc0));
    }
    part(p, new THREE.CylinderGeometry(0.035, 0.035, 7.3, 6), 0x3a322a, CX, gy + 4.45, CZ); // rope, basket top to balloon
    part(p, new THREE.CylinderGeometry(0.85, 0.65, 0.65, 10), 0x9a6b3a, CX, gy + 0.33, CZ); // wicker basket
    part(p, new THREE.CylinderGeometry(0.9, 0.9, 0.08, 10), 0x6b4426, CX, gy + 0.68, CZ); // rim
    part(p, new THREE.CylinderGeometry(0.55, 0.55, 0.08, 10), 0x6b4426, CX, gy + 0.04, CZ); // foot ring
    for (const sx of [-0.5, 0.5]) for (const sz of [-0.5, 0.5])
      part(p, new THREE.CylinderGeometry(0.03, 0.03, 1.1, 5), 0x3a322a, CX + sx, gy + 1.2, CZ + sz);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.tether = mesh;
    this.group.add(mesh);
  }

  private buildBalloon() {
    const p: THREE.BufferGeometry[] = [];
    const env = new THREE.SphereGeometry(3.4, 20, 14);
    env.scale(0.92, 1, 0.92); env.translate(0, 5.4, 0);
    p.push(tint(flat(env), 0x8a1f26)); // dark red
    const stripe = new THREE.TorusGeometry(3.1, 0.14, 6, 32); // thin cream stripe
    stripe.rotateX(Math.PI / 2); stripe.translate(0, 5.4, 0);
    p.push(tint(flat(stripe), 0xe8dcc0));
    const stripe2 = new THREE.TorusGeometry(3.1, 0.14, 6, 32);
    stripe2.rotateX(Math.PI / 2); stripe2.translate(0, 4.1, 0);
    p.push(tint(flat(stripe2), 0xe8dcc0));
    part(p, new THREE.BoxGeometry(1.3, 0.7, 1.3), 0x8a5a2e, 0, 0.35, 0);
    part(p, new THREE.BoxGeometry(1.5, 0.12, 1.5), 0x5a3a1e, 0, 0.72, 0);
    part(p, new THREE.CylinderGeometry(0.24, 0.3, 0.3, 8), 0x2b2f36, 0, 0.9, 0);
    for (const sx of [-0.6, 0.6]) for (const sz of [-0.6, 0.6]) {
      const g = new THREE.CylinderGeometry(0.04, 0.04, 2.4, 5);
      g.translate(sx * 0.9, 1.5, sz * 0.9);
      p.push(tint(flat(g), 0x3a322a));
    }
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.05 }));
    mesh.name = 'heist-balloon';
    mesh.userData.noBatch = true;
    mesh.castShadow = false;
    mesh.visible = false;
    this.balloon = mesh;
    this.group.add(mesh);
  }

  private buildRoofs() {
    // One mesh per roof block in runGroup (run only, hidden when idle). No
    // colliders are made for them, so nothing solid is ever left behind.
    ROOFS.forEach((r, i) => {
      const gy = this.ground(r.x, r.z);
      const y = this.roofY[i];
      const p: THREE.BufferGeometry[] = [];
      part(p, new THREE.BoxGeometry(13, 0.8, 13), 0x6a7078, r.x, y - 0.4, r.z);
      part(p, new THREE.BoxGeometry(13, y - gy, 13), 0x4a5058, r.x, gy + (y - gy) / 2, r.z);
      part(p, new THREE.BoxGeometry(14.4, 0.35, 14.4), 0xffd23f, r.x, y + 0.18, r.z);
      part(p, new THREE.BoxGeometry(2, 1.6, 2), 0x2b2f36, r.x + 4, y + 0.8, r.z - 4);
      const geo = mergeGeometries(p, false);
      p.forEach((g) => g.dispose());
      if (geo) {
        const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 }));
        mesh.castShadow = false; mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false; mesh.updateMatrix();
        mesh.visible = false;
        this.runGroup.add(mesh);
        this.roofMeshes.push(mesh);
      }
      const c = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.6, 0.8), mats.std({ color: 0x3a6a3a, roughness: 0.6, metalness: 0.3 }));
      c.position.set(r.x, this.roofY[i] + 0.3, r.z);
      c.castShadow = false;
      c.visible = false;
      this.runGroup.add(c);
      this.cases.push(c);
      this.rings.push(inst.add('ring', { x: r.x, y: this.roofY[i] + 0.1, z: r.z, scale: 3.5, color: 0xffd23f, owner: this.runGroup }));
      this.rings[this.rings.length - 1].setVisible(false);
    });
  }

  private startHeist() {
    const g = this.game;
    if (this.active || g.player.vehicle || g.dead) return;
    if (!this.open()) {
      g.hud.toast('HEIST PARK CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`);
      return;
    }
    const br = g.feature('BalloonRides') as { debug?: () => { flying?: boolean } } | undefined;
    if (br?.debug?.().flying) {
      g.hud.toast('BALLOON BUSY', 'A Balloon Rides flight is already airborne');
      return;
    }
    this.active = true;
    this.target = 0; this.timeLeft = HEIST_TIME;
    this.px = CX; this.pz = CZ; this.py = this.ground(CX, CZ) + 2;
    this.yaw = Math.atan2(ROOFS[0].x - CX, ROOFS[0].z - CZ);
    this.vy = 0; this.gustDone = false; this.hardDone = false;
    this.cases.forEach((c) => { c.visible = true; });
    g.player.frozen = true; g.player.velocity.set(0, 0, 0);
    if (this.tether) this.tether.visible = false;
    this.runGroup.visible = true;
    if (this.balloon) this.balloon.visible = true;
    g.bus.emit('mission', { kind: 'start', id: 'balloon-rooftop-heist', text: 'Snatch 3 rooftop briefcases' });
    g.bus.emit('toast', { big: 'HEIST AIRBORNE!', small: `Steer to ${ROOFS[0].label} — 4 minutes` });
    (g as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
  }

  private snatch() {
    const g = this.game;
    if (!this.active || this.target >= ROOFS.length) return;
    const r = ROOFS[this.target];
    g.bus.emit('cash', { amount: PAY.petty, reason: 'Rooftop briefcase' });
    g.wanted?.addHeat(40);
    g.bus.emit('toast', { big: `BRIEFCASE ${this.target + 1} OF 3!`, small: `+${PAY.petty} dollars` });
    (g as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.px, this.py, this.pz) });
    this.cases[this.target].visible = false;
    this.target++;
    this.gustDone = false; this.hardDone = false;
    if (this.target >= ROOFS.length) { this.finish(true); return; }
    this.yaw = Math.atan2(ROOFS[this.target].x - this.px, ROOFS[this.target].z - this.pz);
    this.maybeGust();
  }

  private maybeGust() {
    if (this.gustDone) return;
    this.gustDone = true;
    const seed = Math.floor(this.game.gfx.timeOfDay * 10) + this.target * 7;
    if (seed % 10 >= 3) return;
    const a = (this.game.gfx.timeOfDay * 1.7 + this.target) % (Math.PI * 2);
    this.px += Math.sin(a) * 10; this.pz += Math.cos(a) * 10;
    this.game.hud.toast('GUST!', 'Wind shoved the basket 10 m');
    this.game.shake += 0.03;
  }

  private finish(ok: boolean) {
    const g = this.game;
    this.active = false;
    this.setHud('');
    if (this.tether) this.tether.visible = true;
    if (this.balloon) this.balloon.visible = false;
    this.runGroup.visible = false;
    this.roofMeshes.forEach((m) => { m.visible = false; });
    this.cases.forEach((c) => { c.visible = false; });
    g.player.frozen = false; g.player.velocity.set(0, 0, 0);
    g.player.teleport(new THREE.Vector3(CX, this.ground(CX, CZ) + 0.1, CZ));
    g.player.facing = 0;
    if (ok) {
      g.bus.emit('cash', { amount: PAY.big, reason: 'Balloon rooftop heist' });
      g.wanted?.addHeat(120);
      g.bus.emit('mission', { kind: 'pass', id: 'balloon-rooftop-heist' });
      g.bus.emit('toast', { big: 'HEIST COMPLETE!', small: `All 3 briefcases banked +${PAY.big} dollars` });
    } else {
      g.bus.emit('mission', { kind: 'fail', id: 'balloon-rooftop-heist' });
      g.bus.emit('toast', { big: 'HEIST FAILED', small: 'Ballast dropped — back at the park' });
    }
  }

  private syncRoofs() {
    // A block is put up only while nobody is within 10 m of its centre;
    // briefcases and rings stay so a snatch still works at < 6 m.
    ROOFS.forEach((r, i) => { const m = this.roofMeshes[i]; if (m) m.visible = (this.px - r.x) ** 2 + (this.pz - r.z) ** 2 >= 100; });
  }

  private updateFlight(dt: number) {
    const g = this.game, p = g.player;
    if (g.dead || p.health <= 0 || p.vehicle) { this.finish(false); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(false); return; }
    const inp = g.input;
    let steer = inp.axis('KeyA', 'KeyD');
    let trim = (inp.down('KeyW') ? 1 : 0) - (inp.down('KeyS') ? 1 : 0);
    try {
      const s = (g as any).touch?.debug?.().stick as number[] | undefined;
      if (s && (Math.abs(s[0]) > 0.2 || Math.abs(s[1]) > 0.2)) {
        steer = THREE.MathUtils.clamp(s[0], -1, 1);
        trim = THREE.MathUtils.clamp(-s[1], -1, 1);
      }
    } catch { /* keyboard only */ }
    this.yaw += steer * 1.4 * dt;
    const wantVy = trim * 4;
    this.vy += (wantVy - this.vy) * Math.min(1, 2 * dt);
    this.px += Math.sin(this.yaw) * SPEED * dt;
    this.pz += Math.cos(this.yaw) * SPEED * dt;
    this.py += this.vy * dt;
    const floor = this.ground(this.px, this.pz) + 4;
    const ceil = this.ground(this.px, this.pz) + 30;
    if (this.py < floor) { this.py = floor; this.vy = Math.max(this.vy, 0); }
    if (this.py > ceil) { this.py = ceil; this.vy = Math.min(this.vy, 0); }
    const r = ROOFS[this.target];
    const ty = this.roofY[this.target];
    const horiz = Math.hypot(this.px - r.x, this.pz - r.z);
    if (this.py > ty + 1.5) this.hardDone = false;
    if (horiz < 8 && this.py <= ty + 1.2 && !this.hardDone && this.vy < -5) {
      this.hardDone = true;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      g.shake += 0.05;
      g.bus.emit('toast', { big: 'HARD LANDING!', small: 'Basket slammed the roof — 10 seconds lost' });
      (g as any).audio?.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_001.ogg', { volume: 0.4, position: new THREE.Vector3(this.px, this.py, this.pz) });
    }
    if (this.py <= floor + 0.1 && this.vy < -3) { this.vy = 0; }
    this.gustCd = Math.max(0, this.gustCd - dt);
    p.teleport(new THREE.Vector3(this.px, this.py, this.pz));
    p.facing = this.yaw;
    if (this.balloon) {
      this.balloon.position.set(this.px, this.py, this.pz);
      this.balloon.rotation.set(Math.sin(g.time * 1.1) * 0.04, this.yaw, -this.vy * 0.015);
    }
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.15;
      this.setHud(`BALLOON HEIST  ${Math.max(0, Math.ceil(this.timeLeft))} s  ·  ROOF ${Math.min(3, this.target + 1)}/3 — ${r.label}\nALT ${Math.max(0, Math.round(this.py - this.ground(this.px, this.pz)))} m  ·  ${horiz.toFixed(0)} m away`);
    }
    this.blip.x = r.x; this.blip.z = r.z; this.blip.color = '#ffd23f';
    g.frameBlips.push(this.blip);
    this.syncRoofs();
    this.rings.forEach((h, i) => h.setVisible(i === this.target));
    if (horiz < 6 && Math.abs(this.py - ty) < 2.5 && this.cases[this.target].visible) {
      (g as any).interact?.offer({
        id: 'balloon-heist-snatch', x: r.x, y: ty, z: r.z, r: 7, priority: 5,
        label: `Snatch briefcase ${this.target + 1} — +${PAY.petty} dollars`, hold: 1.5,
        act: () => this.snatch(),
      });
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > 400 && !this.active) {
      this.group.visible = false; this.setHud(''); return;
    }
    if (!this.active) this.group.visible = true;
    if (!this.active) { this.runGroup.visible = false; if (this.tether) this.tether.visible = true; }
    if (this.active) { this.updateFlight(dt); return; }
    const p = this.game.player;
    if (!this.open()) {
      this.setHud(`BALLOON HEIST PARK  ·  open ${OPEN_H}:00-${CLOSE_H}:00`);
      return;
    }
    if (p.vehicle || this.game.dead) return;
    const d = Math.hypot(p.position.x - CX, p.position.z - CZ);
    if (d < 6) {
      (this.game as any).interact?.offer({
        id: 'balloon-rooftop-heist-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
        label: `Balloon Rooftop Heist — 3 briefcases, +${PAY.big} dollars`,
        act: () => this.startHeist(),
      });
      this.setHud(`BALLOON HEIST  ·  3 rooftops, 4 minutes, +${PAY.big} dollars`);
    } else {
      this.setHud('');
      if (Math.hypot(cam.x - CX, cam.z - CZ) < 260) {
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#b03a2e';
        this.game.frameBlips.push(this.blip);
      }
    }
    this.rings.forEach((h) => h.setVisible(false));
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.game.player.frozen = false; } catch { /* gone */ }
    this.hud?.remove();
    this.rings.forEach((h) => h.remove());
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).balloonRooftopHeist;
  }
}
