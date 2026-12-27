import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const CX = 340, CZ = -106;          // pavement east of street x = 328, ground y 0
const PUMP_ANGLES = [-0.87, -0.17, 0.87, 1.57]; // east-biased: no pump or fence post in the x=328 lanes
const NEAR = 350;
const RUN_TIME = 240;
const DROP_EVERY = 30;
const DROP_TIME = 6;
const PENALTY = 10;
const CATCH_DIST = 3;
const CATCH_CD = 6;
const FAST_S = 40;
const PUMP_R = 8.5;
const TANK_Y = 17;

interface Pump {
  x: number; z: number; angle: number;
  mesh: THREE.Mesh; mat: THREE.MeshStandardMaterial; done: boolean;
}

export class WaterTowerPumpShift implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();   // tower + pipes + fence: run only
  private pumpGroup = new THREE.Group(); // pumps + wheels: run only
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = RUN_TIME;
  private elapsed = 0;
  private lastPumpAt = 0;
  private dropIn = DROP_EVERY;
  private dropT = 0;
  private foremanCd = 0;
  private pumps: Pump[] = [];
  private foreman: CharacterModel | null = null;
  private routeIdx = 0;
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private shifts = 0;
  private hasTower = false;

  constructor(private game: Game) {
    (game as any).waterTowerPumpShift = this;
    this.group.name = 'water-tower-pump-shift';
    this.runGroup.name = 'water-tower-pump-shift-tower';
    this.runGroup.visible = false;
    this.pumpGroup.name = 'water-tower-pump-shift-pumps';
    this.pumpGroup.visible = false;
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.runGroup);
    this.game.gfx.scene.add(this.pumpGroup);
    try { this.hasTower = !!this.game.feature('WaterTower'); } catch { this.hasTower = false; }
    try { this.shifts = Number(JSON.parse(localStorage.getItem('havocbay-pump-shift') ?? '{}').shifts) || 0; } catch { this.shifts = 0; }
    this.buildKit();   // tower / pipes / fence go in runGroup: run only
    // Rest front only: one lettered PUMP sign facing the street + one ring at (340, -106).
    props.add(this.group, 'sign', { x: CX + 1.3, z: CZ, rotY: -Math.PI / 2, text: 'PUMP', color: 0xffd23f });
    this.buildPumps();
    this.buildForeman();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.fail('You went down - the pumps shut off'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'pump-shift', name: 'PUMP SHIFT', glyph: 'P', bg: '#0e6e8a',
      rows: () => [
        { t: 'Water tower pump shift', s: this.active ? `Pump ${this.idx + 1}/4 - ${Math.max(0, Math.ceil(this.timeLeft))}s${this.dropT > 0 ? ' - PRESSURE DROP' : ''}` : (this.open() ? 'Open 08:00-17:00' : 'Closed - 08:00-17:00'), c: '#ffd23f' },
        { t: 'Start at the tower base', s: `4 pumps, each ${PAY.petty} dollars, finish ${PAY.petty} dollars`, act: () => this.start() },
      ],
    });
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 8 && h < 17;
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    parts.push(g.toNonIndexed());
  }

  private buildKit() {
    // Weathered legs + platforms, grey pipes/fence, and the suburb eye-catcher:
    // a cream tank with one dark band, no glow.
    const weathered: THREE.BufferGeometry[] = [];
    const steel: THREE.BufferGeometry[] = [];
    const tankCream: THREE.BufferGeometry[] = [];
    const tankDark: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2 + Math.PI / 4;
      const bx = Math.cos(a) * 4.2, bz = Math.sin(a) * 4.2;
      this.box(weathered, 0.5, 15, 0.5, CX + bx, 7.5, CZ + bz);
      this.box(weathered, 1.3, 1.3, 1.3, CX + bx * 0.94, 0.65, CZ + bz * 0.94);
    }
    for (const y of [4, 8, 12]) this.box(weathered, 8.4, 0.25, 8.4, CX, y, CZ);
    for (let i = 0; i < 4; i++) {
      const a1 = (i * Math.PI) / 2 + Math.PI / 4, a2 = a1 + Math.PI / 2;
      for (const y of [2.2, 6.2, 10.2]) {
        const x1 = Math.cos(a1) * 4.1, z1 = Math.sin(a1) * 4.1;
        const x2 = Math.cos(a2) * 4.1, z2 = Math.sin(a2) * 4.1;
        const len = Math.hypot(x2 - x1, z2 - z1);
        this.box(weathered, len, 0.16, 0.16, (x1 + x2) / 2 + CX, y, (z1 + z2) / 2 + CZ, -Math.atan2(z2 - z1, x2 - x1));
      }
    }
    const pipe = new THREE.CylinderGeometry(0.35, 0.35, 15, 8); pipe.translate(CX + 4.6, 7.5, CZ); steel.push(pipe.toNonIndexed());
    for (const a of PUMP_ANGLES) {
      const px = CX + Math.cos(a) * PUMP_R, pz = CZ + Math.sin(a) * PUMP_R;
      const pipe2 = new THREE.CylinderGeometry(0.22, 0.22, 8.2, 6); pipe2.rotateZ(Math.PI / 2); pipe2.translate((px + CX) / 2, 0.9, (pz + CZ) / 2); steel.push(pipe2.toNonIndexed());
    }
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      if (Math.cos(a) < 0.3) continue;   // east side only: no fence post in the x = 328 lanes
      this.box(steel, 0.18, 1.1, 0.18, CX + Math.cos(a) * 13, 0.55, CZ + Math.sin(a) * 13);
    }
    const cyl = new THREE.CylinderGeometry(4.4, 4.4, 3.4, 14); cyl.translate(CX, TANK_Y, CZ); tankCream.push(cyl.toNonIndexed());
    const roof = new THREE.ConeGeometry(4.8, 1.7, 14); roof.translate(CX, TANK_Y + 2.55, CZ); tankCream.push(roof.toNonIndexed());
    const band = new THREE.CylinderGeometry(4.55, 4.55, 0.35, 14); band.translate(CX, TANK_Y + 1.3, CZ); tankDark.push(band.toNonIndexed());
    const rim = new THREE.TorusGeometry(4.4, 0.09, 6, 20).rotateX(Math.PI / 2).translate(CX, TANK_Y + 1.72, CZ); tankDark.push(rim.toNonIndexed());
    const addMesh = (parts: THREE.BufferGeometry[], mat: THREE.MeshStandardMaterial) => {
      const geo = mergeGeometries(parts, false); parts.forEach((p) => p.dispose());
      if (!geo) return;
      this.myGeos.push(geo);
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      m.userData.noBatch = true; this.runGroup.add(m);
    };
    addMesh(weathered, mats.std({ color: 0x6e6257, roughness: 0.92, metalness: 0.25 }));
    addMesh(steel, mats.std({ color: 0x4a5560, roughness: 0.55, metalness: 0.75 }));
    addMesh(tankCream, mats.std({ color: 0xf2e6c8, roughness: 0.7, metalness: 0.15 }));
    addMesh(tankDark, mats.std({ color: 0x3a3f45, roughness: 0.6, metalness: 0.5 }));
  }

  private buildPumps() {
    // Exactly 4 pump meshes, each with its own unique material for done/dropping state.
    const geo = new THREE.CylinderGeometry(0.8, 0.95, 2.1, 10);
    this.myGeos.push(geo);
    for (let i = 0; i < 4; i++) {
      const a = PUMP_ANGLES[i];
      const x = CX + Math.cos(a) * PUMP_R, z = CZ + Math.sin(a) * PUMP_R;
      const mat = mats.unique({ color: 0x2f8f5a, roughness: 0.45, metalness: 0.6, emissive: 0xffd23f, emissiveIntensity: 0.45 });
      this.myMats.push(mat);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, 1.05, z);
      mesh.castShadow = false; mesh.userData.noBatch = true;
      this.pumpGroup.add(mesh);
      const wheelGeo = new THREE.TorusGeometry(0.42, 0.06, 6, 12);
      this.myGeos.push(wheelGeo);
      const wheel = new THREE.Mesh(wheelGeo, mats.std({ color: 0xc9a227, roughness: 0.4, metalness: 0.8 }));
      wheel.position.set(x, 2.45, z); wheel.rotation.x = Math.PI / 2; wheel.castShadow = false; wheel.userData.noBatch = true;
      this.pumpGroup.add(wheel);
      this.pumps.push({ x, z, angle: a, mesh, mat, done: false });
    }
  }

  private buildForeman() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.37));
    m.object.position.set(CX + PUMP_R, 0, CZ);
    m.object.visible = false;
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
    this.foreman = m;
  }

  private resetPumps() {
    for (const p of this.pumps) {
      p.done = false;
      p.mat.emissive.setHex(0xffd23f); p.mat.emissiveIntensity = 0.45;
    }
  }

  private start() {
    if (this.active || !this.open()) return;
    const p = this.game.player.position;
    if (p.y > 2.5 || (p.x - CX) ** 2 + (p.z - CZ) ** 2 > 49) return;
    this.active = true;
    this.idx = 0; this.timeLeft = RUN_TIME; this.elapsed = 0; this.lastPumpAt = 0;
    this.dropIn = DROP_EVERY; this.dropT = 0; this.foremanCd = 0; this.routeIdx = 0;
    this.runGroup.visible = true;
    this.pumpGroup.visible = true;
    this.resetPumps();
    if (this.foreman) { this.foreman.object.visible = true; this.foreman.object.position.set(this.pumps[0].x, 0, this.pumps[0].z); }
    this.game.bus.emit('mission', { kind: 'start', id: 'water-tower-pump-shift', text: 'Pump 4 tanks in 4 minutes, 08:00-17:00' });
    this.game.hud.toast('PUMP SHIFT', `Pump 1 of 4 - fast pumps under ${FAST_S}s pay double`);
    this.playSound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  private pump(p: Pump) {
    if (!this.active || p.done || this.pumps[this.idx] !== p) return;
    p.done = true;
    const fast = this.elapsed - this.lastPumpAt < FAST_S;
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    let pay = PAY.petty * (fast ? 1.5 : 1);
    if (wanted) pay = Math.round(pay * 1.25);
    p.mat.emissive.setHex(0x2aff5a); p.mat.emissiveIntensity = 0.95;
    this.game.bus.emit('cash', { amount: pay, reason: `pumped water tower tank ${this.idx + 1}` });
    const bits: string[] = [];
    if (fast) bits.push('fast - double');
    if (wanted) bits.push('wanted +25%');
    if (this.dropT > 0) {
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      bits.push(`pressure drop -${PENALTY}s`);
    }
    this.game.hud.toast(`TANK ${this.idx + 1} PUMPED`, `+${pay} dollars${bits.length ? ' - ' + bits.join(', ') : ''}`);
    this.playSound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
    this.idx++; this.lastPumpAt = this.elapsed;
    if (this.timeLeft <= 0) { this.fail('Out of time mid-pump'); return; }
    if (this.idx >= 4) this.finish();
  }

  private finish() {
    this.active = false;
    this.runGroup.visible = false;
    this.pumpGroup.visible = false;
    if (this.foreman) this.foreman.object.visible = false;
    this.ring.setVisible(false);
    this.shifts++;
    try { localStorage.setItem('havocbay-pump-shift', JSON.stringify({ shifts: this.shifts })); } catch { /* private mode */ }
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'water tower pump shift complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'water-tower-pump-shift' });
    this.game.hud.toast('SHIFT BANKED!', `All 4 tanks pumped - +${PAY.petty} dollars bonus`);
    this.playSound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
  }

  private fail(why: string) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.pumpGroup.visible = false;
    if (this.foreman) this.foreman.object.visible = false;
    this.ring.setVisible(false);
    this.resetPumps();
    this.game.bus.emit('mission', { kind: 'fail', id: 'water-tower-pump-shift' });
    this.game.hud.toast('SHIFT FAILED', why);
  }

  private updateForeman(dt: number) {
    const f = this.foreman;
    if (!f || !this.active || this.pumps.length < 2) return;
    const wp = this.pumps[this.routeIdx];
    const pos = f.object.position;
    const dx = wp.x - pos.x, dz = wp.z - pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.1) {
      this.routeIdx = (this.routeIdx + 1) % this.pumps.length;
      f.play('idle', 0.2);
    } else {
      const speed = 2.4;
      pos.x += (dx / dist) * speed * dt;
      pos.z += (dz / dist) * speed * dt;
      f.object.rotation.y = Math.atan2(dx, dz);
      f.play('walk', 0.15);
    }
    f.update(dt);
    if (this.foremanCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - pos.x, p.z - pos.z) < CATCH_DIST) {
      this.foremanCd = CATCH_CD;
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      this.game.hud.toast('FOREMAN SPOTTED YOU', `-${PENALTY} seconds - keep clear of the patrol`);
      this.playSound('/assets/audio/kenney-interface-sounds/back_001.ogg', 0.4);
      if (this.timeLeft <= 0) this.fail('The foreman caught you red-handed');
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
    this.runGroup.visible = near && this.active;
    this.pumpGroup.visible = near && this.active;
    if (!near) { this.setHud(''); this.ring?.setVisible(false); return; }
    if (this.foremanCd > 0) this.foremanCd -= dt;
    if (this.active) {
      this.timeLeft -= dt; this.elapsed += dt;
      if (this.dropT > 0) this.dropT -= dt;
      else { this.dropIn -= dt; if (this.dropIn <= 0) { this.dropT = DROP_TIME; this.dropIn = DROP_EVERY; this.game.hud.toast('PRESSURE DROP', `${DROP_TIME}s drop - a pump now costs ${PENALTY}s`); } }
      if (this.dropT > 0) for (const p of this.pumps) if (!p.done) { p.mat.emissive.setHex(0xff3020); p.mat.emissiveIntensity = 0.8; }
      else for (const p of this.pumps) if (!p.done) { p.mat.emissive.setHex(0xffd23f); p.mat.emissiveIntensity = 0.45; }
      this.updateForeman(dt);
      const p = this.pumps[this.idx];
      if (p) {
        this.blip.x = p.x; this.blip.z = p.z; this.blip.color = this.dropT > 0 ? '#ff5a3c' : '#ffd23f';
        this.game.frameBlips.push(this.blip);
        this.ring.set(p.x, 0.06, p.z, 2.1 + Math.sin(this.game.time * 4) * 0.3);
        this.ring.setVisible(true);
        const pl = this.game.player.position;
        if (!this.game.player.vehicle && !this.game.dead && pl.y < 2.5 && (pl.x - p.x) ** 2 + (pl.z - p.z) ** 2 < 16) {
          const fastLeft = FAST_S - (this.elapsed - this.lastPumpAt);
          (this.game as any).interact?.offer({
            id: `water-tower-pump-${this.idx}`, x: p.x, y: 1, z: p.z, r: 4, priority: 6, hold: 1.5,
            label: `Hold to pump tank ${this.idx + 1} of 4 - ${fastLeft > 0 ? `${PAY.petty * 1.5} dollars (fast!)` : `${PAY.petty} dollars`}`,
            act: () => this.pump(p),
          });
        }
      }
      this.setHud(`PUMP SHIFT ${this.idx}/4 TANKS - ${Math.max(0, Math.ceil(this.timeLeft))}s${this.dropT > 0 ? ` - PRESSURE DROP ${Math.ceil(this.dropT)}s` : ` - drop in ${Math.ceil(this.dropIn)}s`}${this.idx < 4 && this.elapsed - this.lastPumpAt < FAST_S ? ' - FAST BONUS LIVE' : ''}`);
      if (this.active && this.timeLeft <= 0) this.fail('Out of time - pressure held');
      return;
    }
    const open = this.open();
    this.setHud(open ? `PUMP SHIFT - 4 tanks, each ${PAY.petty} dollars, finish ${PAY.petty} dollars - shifts banked ${this.shifts}` : 'PUMP SHIFT - closed, 08:00 to 17:00');
    this.ring.set(CX, 0.06, CZ, 2.5 + Math.sin(this.game.time * 3) * 0.3);
    this.ring.setVisible(true);
    const p = this.game.player.position;
    if (open && !this.game.player.vehicle && !this.game.dead && p.y < 2.5 && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
      (this.game as any).interact?.offer({ id: 'water-tower-pump-start', x: CX, y: 1, z: CZ, r: 7, priority: 5, label: `Start pump shift - 4 tanks, finish pays ${PAY.petty} dollars`, act: () => this.start() });
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      pump: this.idx + 1,
      pumped: this.idx,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      open: this.open(),
      dropping: this.dropT > 0,
      hasForeman: !!this.foreman,
      hasTower: this.hasTower,
      pumps: this.pumps.length,
      shifts: this.shifts,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.runGroup);
    this.game.gfx.scene.remove(this.pumpGroup);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).waterTowerPumpShift;
  }
}
