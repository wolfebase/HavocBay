import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -392, CZ = -28;
const NEAR = 350;
const RUN_TIME = 240;
const SHIFT_EVERY = 30;
const SHIFT_TIME = 6;
const PENALTY = 10;
const CATCH_DIST = 3;
const CATCH_CD = 6;
const TANK_Y = 18;

interface Valve {
  x: number; z: number; angle: number;
  mesh: THREE.Mesh; mat: THREE.MeshStandardMaterial; cracked: boolean;
}

export class WaterTowerHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = RUN_TIME;
  private shiftIn = SHIFT_EVERY;
  private shiftT = 0;
  private guardCd = 0;
  private valves: Valve[] = [];
  private guard: CharacterModel | null = null;
  private route: { x: number; y: number; z: number }[] = [];
  private routeIdx = 0;
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a3c', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private best = 0;

  constructor(private game: Game) {
    (game as any).waterTowerHeist = this;
    this.group.name = 'water-tower-heist';
    this.game.gfx.scene.add(this.group);
    try { const wt = this.game.feature('WaterTower'); if (wt && typeof (wt as any).debug === 'function') (wt as any).debug(); } catch { /* no WaterTower feature: build kit below */ }
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-water-tower') ?? '{}').best) || 0; } catch { this.best = 0; }
    // No WaterTower feature is shipped, so always build the merged tower kit as the fallback.
    this.buildTower();
    this.buildValves();
    this.buildGuard();
    this.buildRoute();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.fail('You went down - the valves sealed'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'water-tower', name: 'WATER TOWER', glyph: 'W', bg: '#117a65',
      rows: () => [
        { t: 'Water tower heist', s: this.active ? `Valve ${this.idx + 1}/4 - ${Math.max(0, Math.ceil(this.timeLeft))}s` : (this.open() ? 'Open 20:00-03:00' : 'Closed - 20:00-03:00'), c: '#ffd23f' },
        { t: 'Start at the tower base', s: `${PAY.heist} dollars for all 4 valves`, act: () => this.start() },
      ],
    });
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 20 || h < 3;
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    parts.push(g.toNonIndexed());
  }

  private buildTower() {
    const steel: THREE.BufferGeometry[] = [];
    const tank: THREE.BufferGeometry[] = [];
    // Four splayed legs + cross braces + platforms.
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2 + Math.PI / 4;
      const bx = Math.cos(a) * 4.4, bz = Math.sin(a) * 4.4;
      this.box(steel, 0.55, 16, 0.55, CX + bx, 8, CZ + bz);
      this.box(steel, 1.4, 1.4, 1.4, CX + bx * 0.94, 0.7, CZ + bz * 0.94);
    }
    for (const y of [4, 8, 12]) this.box(steel, 8.6, 0.25, 8.6, CX, y, CZ);
    for (let i = 0; i < 4; i++) {
      const a1 = (i * Math.PI) / 2 + Math.PI / 4, a2 = a1 + Math.PI / 2;
      for (const y of [2.2, 6.2, 10.2]) {
        const x1 = Math.cos(a1) * 4.3, z1 = Math.sin(a1) * 4.3;
        const x2 = Math.cos(a2) * 4.3, z2 = Math.sin(a2) * 4.3;
        const len = Math.hypot(x2 - x1, z2 - z1);
        this.box(steel, len, 0.18, 0.18, (x1 + x2) / 2 + CX, y, (z1 + z2) / 2 + CZ, -Math.atan2(z2 - z1, x2 - x1));
        this.box(steel, len, 0.18, 0.18, (x1 + x2) / 2 + CX, y + 1.6, (z1 + z2) / 2 + CZ, -Math.atan2(z2 - z1, x2 - x1));
      }
    }
    // Ladder up the east face (rails + rungs), where the guard climbs.
    const lx = CX + 5.1;
    this.box(steel, 0.12, 15.6, 0.12, lx, 7.8, CZ - 0.45);
    this.box(steel, 0.12, 15.6, 0.12, lx, 7.8, CZ + 0.45);
    for (let y = 0.5; y < 16; y += 0.6) this.box(steel, 0.1, 0.1, 0.8, lx, y, CZ);
    // Main tank: cylinder + cone roof + inlet pipe.
    const cyl = new THREE.CylinderGeometry(4.6, 4.6, 3.6, 14); cyl.translate(CX, TANK_Y, CZ); tank.push(cyl.toNonIndexed());
    const roof = new THREE.ConeGeometry(5.0, 1.8, 14); roof.translate(CX, TANK_Y + 2.7, CZ); tank.push(roof.toNonIndexed());
    const pipe = new THREE.CylinderGeometry(0.45, 0.45, 8, 8); pipe.translate(CX + 4.2, TANK_Y - 3, CZ + 2); tank.push(pipe.toNonIndexed());
    const band = new THREE.CylinderGeometry(4.75, 4.75, 0.35, 14); band.translate(CX, TANK_Y + 1.4, CZ); tank.push(band.toNonIndexed());
    const steelGeo = mergeGeometries(steel, false); steel.forEach((p) => p.dispose());
    if (steelGeo) {
      this.myGeos.push(steelGeo);
      const m = new THREE.Mesh(steelGeo, mats.std({ color: 0x4a4f57, roughness: 0.55, metalness: 0.75 }));
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    }
    const tankGeo = mergeGeometries(tank, false); tank.forEach((p) => p.dispose());
    if (tankGeo) {
      this.myGeos.push(tankGeo);
      const m = new THREE.Mesh(tankGeo, mats.std({ color: 0x7a4a2b, roughness: 0.7, metalness: 0.35 }));
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    }
  }

  private buildValves() {
    const geo = new THREE.CylinderGeometry(0.85, 0.95, 2.2, 10);
    this.myGeos.push(geo);
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      const x = CX + Math.cos(a) * 8.5, z = CZ + Math.sin(a) * 8.5;
      const mat = mats.unique({ color: 0x2f6f4f, roughness: 0.5, metalness: 0.6, emissive: 0xff3020, emissiveIntensity: 0.55 });
      this.myMats.push(mat);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, 1.1, z);
      mesh.castShadow = false;
      mesh.userData.noBatch = true;
      this.group.add(mesh);
      // Valve wheel + pipe stub in one shared-material mesh.
      const wheelGeo = new THREE.TorusGeometry(0.45, 0.07, 6, 12);
      this.myGeos.push(wheelGeo);
      const wheel = new THREE.Mesh(wheelGeo, mats.std({ color: 0xc9a227, roughness: 0.4, metalness: 0.8 }));
      wheel.position.set(x, 2.5, z); wheel.rotation.x = Math.PI / 2; wheel.castShadow = false; wheel.userData.noBatch = true;
      this.group.add(wheel);
      this.valves.push({ x, z, angle: a, mesh, mat, cracked: false });
    }
  }

  private buildGuard() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('police', false, () => 0.61));
    m.object.position.set(CX + 5.1, 0, CZ);
    m.object.visible = false;
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
    this.guard = m;
  }

  private buildRoute() {
    // Spiral up the ladder side to the top platform, then back down the other face.
    for (let y = 0; y <= 14; y += 2.8) {
      const a = Math.PI / 2 + (y / 14) * Math.PI * 1.25;
      this.route.push({ x: CX + Math.cos(a) * 5.2, y, z: CZ + Math.sin(a) * 5.2 });
    }
    for (let y = 14; y >= 0; y -= 2.8) {
      const a = Math.PI / 2 + Math.PI * 1.25 + ((14 - y) / 14) * Math.PI * 0.75;
      this.route.push({ x: CX + Math.cos(a) * 5.2, y, z: CZ + Math.sin(a) * 5.2 });
    }
  }

  private start() {
    if (this.active || !this.open()) return;
    const p = this.game.player.position;
    if (p.y > 2.5 || (p.x - CX) ** 2 + (p.z - CZ) ** 2 > 49) return;
    this.active = true;
    this.idx = 0;
    this.timeLeft = RUN_TIME;
    this.shiftIn = SHIFT_EVERY;
    this.shiftT = 0;
    this.guardCd = 0;
    this.routeIdx = 0;
    for (const v of this.valves) { v.cracked = false; v.mat.emissive.setHex(0xff3020); v.mat.emissiveIntensity = 0.55; }
    if (this.guard) { this.guard.object.visible = true; this.guard.object.position.set(CX + 5.1, 0, CZ); }
    this.game.bus.emit('mission', { kind: 'start', id: 'water-tower-heist', text: 'Crack 4 tower valves in 4 minutes, 20:00-03:00' });
    this.game.hud.toast('WATER TOWER HEIST', `Crack valve 1 of 4 - ${PAY.heist} dollars if you finish`);
    this.playSound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  private crack(v: Valve) {
    if (!this.active || v.cracked || this.valves[this.idx] !== v) return;
    v.cracked = true;
    v.mat.emissive.setHex(0x2aff5a); v.mat.emissiveIntensity = 0.9;
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `cracked water tower valve ${this.idx + 1}` });
    if (this.shiftT > 0) {
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      this.game.hud.toast(`VALVE ${this.idx + 1} CRACKED`, `+${pay} dollars - mid pressure-shift, -${PENALTY}s`);
    } else {
      this.game.hud.toast(`VALVE ${this.idx + 1} CRACKED`, wanted ? `+${pay} dollars (wanted bonus)` : `+${pay} dollars`);
    }
    this.playSound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
    this.idx++;
    if (this.timeLeft <= 0) { this.fail('Out of time mid-crack'); return; }
    if (this.idx >= 4) this.finish();
  }

  private finish() {
    this.active = false;
    if (this.guard) this.guard.object.visible = false;
    this.ring.setVisible(false);
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'water tower heist complete' });
    try { this.game.wanted?.addHeat(100); } catch { /* heat optional */ }
    this.game.bus.emit('mission', { kind: 'pass', id: 'water-tower-heist' });
    this.game.hud.toast('HEIST COMPLETE', `All 4 valves - +${PAY.heist} dollars`);
    this.playSound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    if (4 > this.best) { this.best = 4; try { localStorage.setItem('havocbay-water-tower', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
  }

  private fail(why: string) {
    if (!this.active) return;
    this.active = false;
    if (this.guard) this.guard.object.visible = false;
    this.ring.setVisible(false);
    for (const v of this.valves) { v.cracked = false; v.mat.emissive.setHex(0xff3020); v.mat.emissiveIntensity = 0.55; }
    this.game.bus.emit('mission', { kind: 'fail', id: 'water-tower-heist' });
    this.game.hud.toast('HEIST FAILED', why);
  }

  private updateGuard(dt: number) {
    const g = this.guard;
    if (!g || !this.active || this.route.length < 2) return;
    const wp = this.route[this.routeIdx];
    const pos = g.object.position;
    const dx = wp.x - pos.x, dy = wp.y - pos.y, dz = wp.z - pos.z;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (dist < 1.2) {
      this.routeIdx = (this.routeIdx + 1) % this.route.length;
      g.play('idle', 0.2);
    } else {
      const speed = 2.6;
      pos.x += (dx / dist) * speed * dt;
      pos.y += (dy / dist) * speed * dt;
      pos.z += (dz / dist) * speed * dt;
      g.object.rotation.y = Math.atan2(dx, dz);
      g.play('walk', 0.15);
    }
    g.update(dt);
    if (this.guardCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - pos.x, p.y - pos.y, p.z - pos.z) < CATCH_DIST) {
      this.guardCd = CATCH_CD;
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      try { this.game.wanted?.addHeat(25); } catch { /* heat optional */ }
      this.game.hud.toast('GUARD CAUGHT YOU', `-${PENALTY} seconds - lose the ladder route`);
      this.playSound('/assets/audio/kenney-interface-sounds/back_001.ogg', 0.4);
      if (this.timeLeft <= 0) this.fail('The tower guard caught you');
    }
  }

  private playSound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* no audio yet */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.guardCd > 0) this.guardCd -= dt;
    if (this.active) {
      this.timeLeft -= dt;
      if (this.shiftT > 0) this.shiftT -= dt;
      else { this.shiftIn -= dt; if (this.shiftIn <= 0) { this.shiftT = SHIFT_TIME; this.shiftIn = SHIFT_EVERY; this.game.hud.toast('PRESSURE SHIFT', `${SHIFT_TIME}s shift - a crack now costs ${PENALTY}s`); } }
      this.updateGuard(dt);
      const v = this.valves[this.idx];
      if (v) {
        this.blip.x = v.x; this.blip.z = v.z; this.blip.color = '#ff5a3c';
        this.game.frameBlips.push(this.blip);
        this.ring.set(v.x, 0.06, v.z, 2.2 + Math.sin(this.game.time * 4) * 0.3);
        this.ring.setVisible(true);
        const p = this.game.player.position;
        if (!this.game.player.vehicle && !this.game.dead && p.y < 2.5 && (p.x - v.x) ** 2 + (p.z - v.z) ** 2 < 16) {
          (this.game as any).interact?.offer({ id: `water-tower-valve-${this.idx}`, x: v.x, y: 1, z: v.z, r: 4, priority: 6, hold: 1.5, label: `Hold to crack valve ${this.idx + 1} of 4 - ${PAY.petty} dollars`, act: () => this.crack(v) });
        }
      }
      this.setHud(`WATER TOWER ${this.idx}/4 VALVES - ${Math.max(0, Math.ceil(this.timeLeft))}s${this.shiftT > 0 ? ` - PRESSURE SHIFT ${Math.ceil(this.shiftT)}s` : ''}`);
      if (this.active && this.timeLeft <= 0) this.fail('Out of time - the pressure held');
      return;
    }
    const open = this.open();
    this.setHud(open ? (this.best > 0 ? `WATER TOWER - best 4/4 - 20:00 to 03:00` : 'WATER TOWER - 20:00 to 03:00') : 'WATER TOWER - closed, 20:00 to 03:00');
    this.ring.set(CX, 0.06, CZ, 2 + Math.sin(this.game.time * 3) * 0.3);
    this.ring.setVisible(open);
    const p = this.game.player.position;
    if (open && !this.game.player.vehicle && !this.game.dead && p.y < 2.5 && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
      (this.game as any).interact?.offer({ id: 'water-tower-start', x: CX, y: 1, z: CZ, r: 7, priority: 5, hold: 1.5, label: `Start water tower heist - ${PAY.heist} dollars`, act: () => this.start() });
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      valve: this.idx + 1,
      cracked: this.idx,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      open: this.open(),
      shifting: this.shiftT > 0,
      hasGuard: !!this.guard,
      valves: this.valves.length,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).waterTowerHeist;
  }
}
