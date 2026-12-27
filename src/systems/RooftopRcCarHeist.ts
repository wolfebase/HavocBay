/**
 * S937 - Rooftop RC Car Heist. Night 19:00-24:00, on a midtown roof at
 * (451, -136) in the park (36 x 36 m roof, clear of every street): an
 * on-foot interact offer starts a 4-minute run. Drive the RC
 * car (WASD / tap-stick) over 4 gem crates in order on the roof plane, hold
 * to grab each (+PAY.petty), finish for PAY.gig. A wind gust (30% per crate)
 * shoves the RC car 5 m; driving off the roof edge ends the run.
 * Roof source: game.feature('Rooftops') / ('RoofRoutes') are checked first,
 * but neither exposes a usable roof list, so the roof is built once as
 * merged boxes (R1) at a flat height - the RC plane is guaranteed flat.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = 451, CZ = -136;
const HALF = 18; // roof is 36 x 36 m, edges >= 10 m from any street centre line
const OPEN_H = 19, CLOSE_H = 24;
const HEIST_TIME = 240;
const GRAB_R = 2.4;
const GEMS: { x: number; z: number }[] = [
  { x: CX - 14, z: CZ - 12 },
  { x: CX + 14, z: CZ - 10 },
  { x: CX - 12, z: CZ + 12 },
  { x: CX + 13, z: CZ + 13 },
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

export class RooftopRcCarHeist implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private rc: THREE.Mesh | null = null;
  private crates: THREE.Mesh[] = [];
  private crateGeo: THREE.BufferGeometry | null = null;
  private ring: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff4fd8', size: 9 };
  private disposed = false;
  private active = false;
  private roofY = 14;
  private gy = 0;
  private px = CX; private pz = CZ; private yaw = 0; private speed = 0;
  private timeLeft = HEIST_TIME;
  private target = 0;
  private gustSeed = 0;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).rooftopRcCarHeist = this;
    this.group.name = 'rooftop-rc-car-heist';
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat */ }
    this.roofY = this.gy + 14;
    // No usable roof API: probe, then fall back to merged roof boxes.
    try {
      const a = game.feature('Rooftops') as { debug?: () => unknown } | undefined;
      const b = game.feature('RoofRoutes') as { debug?: () => unknown } | undefined;
      void a?.debug?.(); void b?.debug?.();
    } catch { /* fallback roof below */ }
    this.buildRoof();
    this.buildRc();
    this.buildCrates();
    this.ring = inst.add('ring', { x: GEMS[0].x, y: this.roofY + 0.1, z: GEMS[0].z, scale: 3, color: 0xff4fd8, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'rc-heist', name: 'RC HEIST', glyph: 'R', bg: '#7a2d8a',
          rows: () => [
            { t: 'Rooftop RC Heist', s: this.active ? `Gem ${this.target + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : this.open() ? 'Open 19:00-24:00 - 4 gems, finish pays gig' : 'Closed - open 19:00-24:00', c: '#ff4fd8' },
            { t: 'Start a heist', s: `Finish pays ${PAY.gig} dollars`, act: () => this.start() },
          ],
        });
      } catch { /* phone app optional */ }
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, target: this.target,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), wins: this.wins,
      x: +this.px.toFixed(1), z: +this.pz.toFixed(1), hours: this.open() ? 'open' : 'closed',
    };
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private buildRoof() {
    const p: THREE.BufferGeometry[] = [];
    const gy = this.gy, y = this.roofY;
    part(p, new THREE.BoxGeometry(HALF * 2, y - gy, HALF * 2), 0x4a5058, CX, gy + (y - gy) / 2, CZ);
    part(p, new THREE.BoxGeometry(HALF * 2 + 1.2, 0.7, HALF * 2 + 1.2), 0x6a7078, CX, y - 0.35, CZ);
    part(p, new THREE.BoxGeometry(HALF * 2 + 1.4, 0.5, HALF * 2 + 1.4), 0x8a8f96, CX, y + 0.25, CZ);
    // parapet
    part(p, new THREE.BoxGeometry(HALF * 2 + 1.4, 0.9, 0.35), 0x3a3f46, CX, y + 0.7, CZ - HALF - 0.5);
    part(p, new THREE.BoxGeometry(HALF * 2 + 1.4, 0.9, 0.35), 0x3a3f46, CX, y + 0.7, CZ + HALF + 0.5);
    part(p, new THREE.BoxGeometry(0.35, 0.9, HALF * 2 + 1.4), 0x3a3f46, CX - HALF - 0.5, y + 0.7, CZ);
    part(p, new THREE.BoxGeometry(0.35, 0.9, HALF * 2 + 1.4), 0x3a3f46, CX + HALF + 0.5, y + 0.7, CZ);
    // AC units, vent, antenna mast, stair bulkhead
    part(p, new THREE.BoxGeometry(3.2, 1.4, 2.4), 0x9aa0a8, CX - 17, y + 0.7, CZ + 17);
    part(p, new THREE.BoxGeometry(2.6, 1.1, 2.2), 0x7d838c, CX + 17, y + 0.55, CZ - 17);
    part(p, new THREE.CylinderGeometry(0.55, 0.55, 1.1, 10), 0x5a6068, CX + 17, y + 0.55, CZ + 17);
    part(p, new THREE.CylinderGeometry(0.08, 0.12, 5.5, 6), 0x2b2f36, CX - 17, y + 2.75, CZ - 17);
    part(p, new THREE.BoxGeometry(3, 2.6, 2.6), 0x9a958c, CX - 17, y + 1.3, CZ - 6);
    part(p, new THREE.BoxGeometry(3.4, 0.2, 3), 0x5a5650, CX - 17, y + 2.7, CZ - 6);
    // neon launch pad ring on the roof
    part(p, new THREE.TorusGeometry(2.6, 0.09, 6, 28), 0xff4fd8, CX, y + 0.55, CZ, Math.PI / 2, 0, 0);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildRc() {
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.BoxGeometry(0.62, 0.14, 1.05), 0xd83a3a, 0, 0.14, 0);
    part(p, new THREE.BoxGeometry(0.5, 0.12, 0.42), 0x22262e, 0, 0.25, -0.22);
    part(p, new THREE.BoxGeometry(0.54, 0.1, 0.16), 0xffd23f, 0, 0.2, 0.5);
    part(p, new THREE.CylinderGeometry(0.14, 0.14, 0.14, 12), 0x14161a, -0.36, 0.14, 0.36, 0, 0, Math.PI / 2);
    part(p, new THREE.CylinderGeometry(0.14, 0.14, 0.14, 12), 0x14161a, 0.36, 0.14, 0.36, 0, 0, Math.PI / 2);
    part(p, new THREE.CylinderGeometry(0.14, 0.14, 0.14, 12), 0x14161a, -0.36, 0.14, -0.36, 0, 0, Math.PI / 2);
    part(p, new THREE.CylinderGeometry(0.14, 0.14, 0.14, 12), 0x14161a, 0.36, 0.14, -0.36, 0, 0, Math.PI / 2);
    part(p, new THREE.CylinderGeometry(0.02, 0.02, 0.5, 5), 0x9aa0a8, 0.2, 0.45, -0.3);
    part(p, new THREE.BoxGeometry(0.3, 0.06, 0.3), 0x3cdc5a, 0, 0.24, 0.1);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 }));
    mesh.name = 'rc-car';
    mesh.userData.noBatch = true;
    mesh.castShadow = false;
    mesh.visible = false;
    this.rc = mesh;
    this.group.add(mesh);
  }

  private buildCrates() {
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.BoxGeometry(1.1, 0.7, 1.1), 0x8a6a3a, 0, 0.35, 0);
    part(p, new THREE.BoxGeometry(1.2, 0.14, 1.2), 0xff4fd8, 0, 0.74, 0);
    part(p, new THREE.OctahedronGeometry(0.26), 0x7df9ff, 0, 1.05, 0);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    this.crateGeo = geo;
    const mat = mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.4, emissive: 0x331133 });
    for (const g of GEMS) {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(g.x, this.roofY + 0.5, g.z);
      m.castShadow = false;
      this.group.add(m);
      this.crates.push(m);
    }
  }

  private start() {
    const g = this.game;
    if (this.active || g.player.vehicle || g.dead) return;
    if (!this.open()) { g.hud.toast('RC HEIST CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.active = true;
    this.target = 0; this.timeLeft = HEIST_TIME; this.speed = 0;
    this.px = CX; this.pz = CZ;
    this.yaw = Math.atan2(GEMS[0].x - CX, GEMS[0].z - CZ);
    this.gustSeed = Math.floor(g.time) + Math.floor(Math.random() * 1000);
    this.crates.forEach((c) => { c.visible = true; });
    if (this.rc) this.rc.visible = true;
    if (this.ring) { this.ring.set(GEMS[0].x, this.roofY + 0.1, GEMS[0].z, 3); this.ring.setVisible(true); }
    g.player.frozen = true; g.player.velocity.set(0, 0, 0);
    g.bus.emit('mission', { kind: 'start', id: 'rooftop-rc-car-heist', text: 'Drive the RC car to 4 gem crates' });
    g.bus.emit('toast', { big: 'RC HEIST LIVE!', small: 'Drive the RC car to the blipped gem crate' });
    (g as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
  }

  private grab() {
    const g = this.game;
    if (!this.active || this.target >= GEMS.length) return;
    g.bus.emit('cash', { amount: PAY.petty, reason: 'rooftop gem crate' });
    g.wanted?.addHeat(40);
    g.bus.emit('toast', { big: `GEM ${this.target + 1} OF 4!`, small: `+${PAY.petty} dollars` });
    (g as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.px, this.roofY + 1, this.pz) });
    this.crates[this.target].visible = false;
    this.target++;
    if (this.target >= GEMS.length) { this.finish(true); return; }
    if (this.ring) { this.ring.set(GEMS[this.target].x, this.roofY + 0.1, GEMS[this.target].z, 3); }
    this.yaw = Math.atan2(GEMS[this.target].x - this.px, GEMS[this.target].z - this.pz);
    // 30% wind gust: shove the RC car 5 m in a clock-seeded direction
    const roll = (this.gustSeed + this.target * 137) % 10;
    if (roll < 3) {
      const a = (this.gustSeed * 0.37 + this.target * 1.9) % (Math.PI * 2);
      this.px += Math.sin(a) * 5; this.pz += Math.cos(a) * 5;
      this.speed = 0;
      g.shake += 0.04;
      g.bus.emit('toast', { big: 'WIND GUST!', small: 'Gust shoved the RC car 5 m' });
    }
  }

  private finish(ok: boolean, why = '') {
    const g = this.game;
    this.active = false;
    this.setHud('');
    if (this.rc) this.rc.visible = false;
    if (this.ring) this.ring.setVisible(false);
    g.player.frozen = false; g.player.velocity.set(0, 0, 0);
    try { g.player.teleport(new THREE.Vector3(CX, this.gy + 0.1, CZ)); } catch { /* gone */ }
    g.player.facing = 0;
    if (ok) {
      this.wins++;
      g.bus.emit('cash', { amount: PAY.gig, reason: 'rooftop RC car heist' });
      g.wanted?.addHeat(120);
      g.bus.emit('mission', { kind: 'pass', id: 'rooftop-rc-car-heist' });
      g.bus.emit('toast', { big: 'HEIST COMPLETE!', small: `All 4 gems banked +${PAY.gig} dollars` });
    } else {
      g.bus.emit('mission', { kind: 'fail', id: 'rooftop-rc-car-heist' });
      g.bus.emit('toast', { big: 'HEIST FAILED', small: why || `${this.target}/4 gems - no gig payout` });
    }
  }

  private updateDrive(dt: number) {
    const g = this.game, p = g.player;
    if (g.dead || p.health <= 0 || p.vehicle) { this.finish(false, 'Run ended'); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(false, 'Time up'); return; }
    const inp = g.input;
    let throttle = inp.axis('KeyS', 'KeyW');
    let steer = inp.axis('KeyA', 'KeyD');
    try {
      const s = (g as any).touch?.debug?.().stick as number[] | undefined;
      if (s && (Math.abs(s[0]) > 0.15 || Math.abs(s[1]) > 0.15)) {
        steer = THREE.MathUtils.clamp(s[0], -1, 1);
        throttle = THREE.MathUtils.clamp(-s[1], -1, 1);
      }
    } catch { /* keyboard only */ }
    const want = throttle * 7.5;
    this.speed += (want - this.speed) * Math.min(1, 6 * dt);
    if (Math.abs(this.speed) > 0.3) this.yaw += steer * 2.4 * dt * Math.sign(this.speed);
    this.px += Math.sin(this.yaw) * this.speed * dt;
    this.pz += Math.cos(this.yaw) * this.speed * dt;
    if (Math.abs(this.px - CX) > HALF + 0.6 || Math.abs(this.pz - CZ) > HALF + 0.6) {
      this.finish(false, 'RC car fell off the roof edge');
      return;
    }
    p.teleport(new THREE.Vector3(this.px, this.roofY + 0.5, this.pz));
    p.facing = this.yaw;
    if (this.rc) {
      this.rc.position.set(this.px, this.roofY + 0.5, this.pz);
      this.rc.rotation.set(0, this.yaw, THREE.MathUtils.clamp(-this.speed * 0.04, -0.12, 0.12));
    }
    if (this.ring) this.ring.set(GEMS[this.target].x, this.roofY + 0.1, GEMS[this.target].z, 3 + Math.sin(g.time * 4) * 0.4);
    const t = GEMS[this.target];
    this.blip.x = t.x; this.blip.z = t.z; this.blip.color = '#ff4fd8';
    g.frameBlips.push(this.blip);
    const dist = Math.hypot(this.px - t.x, this.pz - t.z);
    if (dist < GRAB_R && this.crates[this.target].visible) {
      (g as any).interact?.offer({
        id: 'rc-heist-grab', x: this.px, y: this.roofY + 0.5, z: this.pz, r: 3, priority: 5,
        label: `Grab gem crate ${this.target + 1} - +${PAY.petty} dollars`, hold: 1,
        act: () => this.grab(),
      });
    }
    const m = Math.floor(Math.max(0, this.timeLeft) / 60), s = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`RC HEIST  ${m}:${String(s).padStart(2, '0')}  ·  GEM ${this.target + 1}/4 - ${dist.toFixed(0)} m away - stay on the roof!`);
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if (!this.active && Math.hypot(cam.x - CX, cam.z - CZ) > 300) {
      this.group.visible = false; this.setHud(''); return;
    }
    this.group.visible = true;
    if (this.active) { this.updateDrive(dt); return; }
    const p = this.game.player;
    if (!this.open()) {
      this.setHud(`RC CAR HEIST  ·  open ${OPEN_H}:00-${CLOSE_H}:00 - 4 gems, finish ${PAY.gig} dollars`);
      return;
    }
    if (p.vehicle || this.game.dead) return;
    const d = Math.hypot(p.position.x - CX, p.position.z - CZ);
    if (d < 6) {
      (this.game as any).interact?.offer({
        id: 'rooftop-rc-car-heist-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
        label: `Rooftop RC Car Heist - 4 gems, finish +${PAY.gig} dollars`,
        act: () => this.start(),
      });
      this.setHud(`RC CAR HEIST  ·  4 gems, 4 minutes, finish ${PAY.gig} dollars`);
    } else {
      this.setHud('');
      if (Math.hypot(cam.x - CX, cam.z - CZ) < 260) {
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ff4fd8';
        this.game.frameBlips.push(this.blip);
      }
    }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.game.player.frozen = false; } catch { /* gone */ }
    this.hud?.remove();
    this.ring?.remove();
    this.crateGeo?.dispose();
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry !== this.crateGeo) m.geometry.dispose();
    });
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).rooftopRcCarHeist;
  }
}
