/**
 * S1159 Coral Crown Heist - steal the crown, beat the current.
 * At (926, 33) on the coast, ground y 1.2, 18:00-23:00, on foot on the reef:
 * start a 4-minute heist at the reef plinth. 4 blipped coral crowns in order, hold 1.5 s at each
 * to lift a crown (PAY.petty each, +25% while wanted), finishing pays
 * PAY.heist. The current shifts every 30 s (a lift mid-shift loses 10 s)
 * and a tide warden ped patrols the reef (caught within 3 m costs 10 s).
 * RoomTideLab exposes no public specimen API (its tanks/pools are internal
 * build only), so this builds its own merged reef + one shared merged
 * crown kit, only polling RoomTideLab to know the lab is alive.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 926, CZ = 33;
const GY = 1.2; // ground height at the coast plot
const NEAR = 350;
const DURATION = 240;
const HOLD_S = 1.5;
const LIFT_R = 4;
const START_R = 5;
const SHIFT_EVERY = 30;
const SHIFT_LEN = 3;
const SHIFT_COST = 10;
const SPOT_R = 3;
const SPOT_COST = 10;
const OPEN_H = 18, CLOSE_H = 23;
const COOLDOWN = 30;

const CROWNS: readonly (readonly [number, number])[] = [
  [CX - 15, CZ - 11], [CX + 15, CZ - 11], [CX - 15, CZ + 13], [CX + 15, CZ + 13],
];
const WARDEN_WP: readonly (readonly [number, number])[] = [
  [CX - 18, CZ - 14], [CX + 18, CZ - 14], [CX + 18, CZ + 16], [CX - 18, CZ + 16],
];

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, yaw = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (yaw) g.rotateY(yaw);
  g.translate(x, y, z);
  return paint(g, hex);
}
function sph(r: number, x: number, y: number, z: number, hex: number, sx = 1, sy = 1, sz = 1): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(r, 12, 9).toNonIndexed();
  g.scale(sx, sy, sz); g.translate(x, y, z);
  return paint(g, hex);
}
function cone(r: number, h: number, x: number, y: number, z: number, hex: number, yaw = 0): THREE.BufferGeometry {
  const g = new THREE.ConeGeometry(r, h, 10).toNonIndexed();
  if (yaw) g.rotateY(yaw);
  g.translate(x, y, z);
  return paint(g, hex);
}
function rock(x: number, y: number, z: number, s: number, hex: number, yaw: number): THREE.BufferGeometry {
  const g = new THREE.DodecahedronGeometry(s, 0).toNonIndexed();
  g.scale(1.3, 0.75, 1); g.rotateY(yaw); g.translate(x, y, z);
  return paint(g, hex);
}

export class CoralCrownHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private ring: InstHandle;
  private arrows: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private crownMeshes: THREE.Mesh[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private crownGeo: THREE.BufferGeometry | null = null;
  private warden: CharacterModel | null = null;
  private wardenWp = 0;
  private spotCd = 0;
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private shiftT = SHIFT_EVERY;
  private shiftLeft = 0;
  private shifts = 0;
  private cooldown = 0;
  private pollT = 0;
  private labSeen = false;
  private phase = 0;
  private m4 = new THREE.Matrix4();
  private disposed = false;

  constructor(private game: Game) {
    (game as any).coralCrownHeist = this;
    this.group.name = 'coral-crown-heist';
    this.dyn.name = 'coral-crown-heist-dyn';
    this.dyn.visible = false;
    this.buildReef();
    this.buildCrowns();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    this.ring = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.dyn, visible: false });
    this.arrows = inst.batch('arrow', 6, { owner: this.dyn, base: new THREE.Matrix4().makeScale(0.7, 0.7, 0.7), color: 0x3ec9ff });
    this.arrows.visible = false;
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.finish(false, 'Run over'); });
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dyn.visible,
      state: this.state,
      lifted: this.idx,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      shiftIn: this.state === 'active' ? Math.ceil(this.shiftT) : 0,
      shifting: this.shiftLeft > 0,
      shifts: this.shifts,
      hoursOpen: this.hoursOpen(),
      labSeen: this.labSeen,
      crowns: this.crownMeshes.length,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private buildReef() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(sph(1, CX, GY - 0.35, CZ, 0xcbb98a, 26, 0.6, 26));
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2 + 0.3;
      parts.push(rock(CX + Math.cos(a) * 22, GY + 0.5, CZ + Math.sin(a) * 18, 1.4 + (i % 3) * 0.45, i % 2 ? 0x7a8288 : 0x9aa2a8, a));
    }
    // pedestal under each crown spot
    for (const [x, z] of CROWNS) {
      parts.push(cyl(1.1, 0.9, x, GY + 0.45, z, 0x8a5a3a));
      parts.push(cyl(1.35, 0.12, x, GY + 0.94, z, 0x6d4a2e));
    }
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 + 0.9;
      const x = CX + Math.cos(a) * (13 + (i % 3) * 3), z = CZ + Math.sin(a) * (10 + (i % 2) * 3);
      parts.push(cone(0.55, 1.7, x, GY + 0.85, z, [0xff5a7a, 0xff8a3d, 0x3ec98a, 0x8a5aff][i % 4], a));
      parts.push(sph(0.4, x + 0.6, GY + 0.35, z + 0.4, 0xffe28a, 1, 0.6, 1));
    }
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + 0.15;
      parts.push(box(0.5, 0.9, 0.5, CX + Math.cos(a) * 9, GY + 0.45, CZ + Math.sin(a) * 8, 0xd95f4b, a));
    }
    // start plinth + tide gauge at the centre
    parts.push(cyl(1.3, 0.5, CX, GY + 0.25, CZ, 0x2a9ab8));
    parts.push(box(0.4, 1.6, 0.4, CX + 2.2, GY + 0.8, CZ - 1.5, 0x14525e, 0.3));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.9, flatShading: true }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private buildCrowns() {
    // ONE merged crown kit, reused by all 4 crown meshes.
    const parts: THREE.BufferGeometry[] = [];
    const band = new THREE.TorusGeometry(0.55, 0.13, 10, 18).toNonIndexed();
    band.rotateX(Math.PI / 2); band.translate(0, 0.15, 0);
    parts.push(paint(band, 0xffd23f));
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      parts.push(cone(0.13, 0.55, Math.cos(a) * 0.55, 0.5, Math.sin(a) * 0.55, i % 2 ? 0xff8a3d : 0xffd23f, a));
      parts.push(sph(0.12, Math.cos(a) * 0.55, 0.15, Math.sin(a) * 0.55, [0xff4d6d, 0x3ec9ff, 0x8a5aff, 0x3cdc5a, 0xff8a3d, 0xffe28a][i]));
    }
    parts.push(sph(0.16, 0, 0.32, 0, 0xff4d6d, 1, 0.7, 1));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.crownGeo = merged;
    this.geos.push(merged);
    const mat = mats.std({ vertexColors: true, roughness: 0.3, metalness: 0.55, flatShading: true });
    for (const [x, z] of CROWNS) {
      const m = new THREE.Mesh(merged, mat);
      m.position.set(x, GY + 1.05, z);
      m.castShadow = false; m.visible = false;
      this.dyn.add(m);
      this.crownMeshes.push(m);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.state === 'active' || this.cooldown > 0 || !this.hoursOpen()) return;
    this.state = 'active';
    this.idx = 0;
    this.timeLeft = DURATION;
    this.shiftT = SHIFT_EVERY;
    this.shiftLeft = 0;
    this.shifts = 0;
    this.spotCd = 0;
    this.dyn.visible = true;
    this.crownMeshes.forEach((m) => { m.visible = true; });
    this.spawnWarden();
    this.markCrown();
    this.game.bus.emit('crime', { kind: 'coral-crown-heist', heat: 60, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(40);
    this.game.bus.emit('mission', { kind: 'start', id: 'coral-crown-heist', text: 'Lift 4 coral crowns before the current shifts you' });
    this.game.hud.toast('CORAL CROWN HEIST', '4 coral crowns, 4 minutes - beat the current');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnWarden() {
    if (this.warden) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('police', false, () => 0.53));
      m.object.position.set(WARDEN_WP[0][0], GY, WARDEN_WP[0][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.warden = m;
    } catch { this.warden = null; }
  }

  private markCrown() {
    const [x, z] = CROWNS[this.idx];
    this.ring.set(x, GY + 0.06, z, 3.5);
    this.ring.setVisible(true);
    this.blip.x = x; this.blip.z = z;
  }

  private liftCrown() {
    if (this.state !== 'active') return;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    const m = this.crownMeshes[this.idx];
    if (m) m.visible = false;
    this.idx++;
    this.game.bus.emit('cash', { amount: pay, reason: 'coral crown heist' });
    this.game.bus.emit('crime', { kind: 'coral-crown-heist', heat: 15, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(10);
    if (this.shiftLeft > 0) {
      this.timeLeft = Math.max(0, this.timeLeft - SHIFT_COST);
      this.game.hud.toast(`CROWN ${this.idx}/4 LIFTED MID-SHIFT`, `-${SHIFT_COST} seconds - +${pay} dollars`);
    } else {
      this.game.hud.toast(`CORAL CROWN ${this.idx}/4 LIFTED`, wanted ? `Wanted bonus - +${pay} dollars` : `+${pay} dollars`);
    }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= CROWNS.length) this.finish(true);
    else this.markCrown();
  }

  private doShift() {
    this.shifts++;
    this.shiftLeft = SHIFT_LEN;
    this.game.shake = Math.max(this.game.shake, 0.05);
    this.game.hud.toast('CURRENT SHIFTING!', `Current shifting for ${SHIFT_LEN}s - lifting now costs ${SHIFT_COST}s`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMining_000.ogg', { volume: 0.6 }); } catch { /* optional */ }
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'coral crown heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'coral-crown-heist' });
      this.game.hud.toast('CROWN HEIST BANKED', `All 4 coral crowns - bonus +${PAY.heist} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'coral-crown-heist' });
      this.game.hud.toast('CROWN HEIST FAILED', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    if (this.warden) { this.group.remove(this.warden.object); this.warden = null; }
    this.crownMeshes.forEach((m) => { m.visible = false; });
    this.dyn.visible = false;
    this.ring.setVisible(false);
    this.arrows.visible = false;
    this.shiftLeft = 0;
  }

  private updateWarden(dt: number) {
    const g = this.warden;
    if (!g) return;
    const [tx, tz] = WARDEN_WP[this.wardenWp];
    const o = g.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist >= 1.2) {
      const speed = 1.7;
      o.position.x += (dx / dist) * speed * dt;
      o.position.z += (dz / dist) * speed * dt;
      o.rotation.y = Math.atan2(dx, dz);
      try { g.play('walk', 0); } catch { /* clip loading */ }
    } else {
      this.wardenWp = (this.wardenWp + 1) % WARDEN_WP.length;
      try { g.play('idle', 0); } catch { /* clip loading */ }
    }
    if (this.spotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < SPOT_R) {
      this.spotCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      this.game.wanted.addHeat(25);
      this.game.hud.toast('CAUGHT BY TIDE WARDEN', `-${SPOT_COST} seconds`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  private animateCrowns(dt: number) {
    this.phase += dt * 2.2;
    for (let i = 0; i < this.crownMeshes.length; i++) {
      const m = this.crownMeshes[i];
      if (!m.visible) continue;
      const [x, z] = CROWNS[i];
      m.position.set(x, GY + 1.05 + Math.sin(this.phase + i * 1.3) * 0.09, z);
      m.rotation.y = Math.sin(this.phase * 0.6 + i) * 0.5;
    }
    const shifting = this.shiftLeft > 0;
    this.arrows.visible = shifting;
    if (!shifting) return;
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + this.phase * 0.25;
      this.m4.makeTranslation(CX + Math.cos(a) * 14, GY + 1.1, CZ + Math.sin(a) * 11);
      this.arrows.setMatrixAt(i, this.m4);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    this.pollT -= dt;
    if (this.pollT <= 0) {
      this.pollT = 0.5;
      this.labSeen = !!this.game.feature('RoomTideLab');
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;

    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the current took the crowns'); return; }
      if (this.shiftLeft > 0) this.shiftLeft -= dt;
      else {
        this.shiftT -= dt;
        if (this.shiftT <= 0) { this.shiftT = SHIFT_EVERY; this.doShift(); }
      }
      const [lx, lz] = CROWNS[this.idx];
      const wanted = this.game.wanted.level > 0;
      this.setHud(`CORAL CROWN ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left - ${this.shiftLeft > 0 ? 'CURRENT SHIFTING!' : `shift in ${Math.ceil(this.shiftT)}s`}${wanted ? ' - wanted +25%' : ''}`);
      this.blip.x = lx; this.blip.z = lz;
      if (camFar) return;
      this.dyn.visible = true;
      this.game.frameBlips.push(this.blip);
      this.animateCrowns(dt);
      this.updateWarden(dt);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - lx, p.z - lz) < LIFT_R) {
        inter.offer({
          id: 'coral-crown-heist', x: lx, y: 1, z: lz, r: LIFT_R, priority: 8, hold: HOLD_S,
          label: `Hold to lift coral crown ${this.idx + 1}/4 - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
          act: () => this.liftCrown(),
        });
      }
      return;
    }

    if (camFar) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const open = this.hoursOpen();
    this.setHud(open
      ? (this.cooldown > 0 ? `CORAL CROWNS - next heist in ${Math.ceil(this.cooldown)}s` : `CORAL CROWNS - lift 4 crowns, bank ${PAY.heist} dollars`)
      : `CROWN HEISTS ${OPEN_H}:00-${CLOSE_H}:00`);
    const inter = (this.game as any).interact;
    if (!inter || this.game.player.vehicle || Math.hypot(p.x - CX, p.z - CZ) >= START_R) return;
    if (open && this.cooldown <= 0) {
      inter.offer({
        id: 'coral-crown-start', x: CX, y: 1, z: CZ, r: START_R, priority: 5, hold: 1,
        label: `Start crown heist - 4 crowns, bank ${PAY.heist} dollars`,
        act: () => this.start(),
      });
    } else {
      inter.offer({
        id: 'coral-crown-closed', x: CX, y: 1, z: CZ, r: START_R, priority: 3,
        label: open ? 'Next heist is restocking' : `Crown heists ${OPEN_H}:00-${CLOSE_H}:00`,
        act: () => this.game.hud.toast('REEF CLOSED', `Crown heists run ${OPEN_H}:00-${CLOSE_H}:00`),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    this.ring.remove();
    this.arrows.dispose();
    this.hud?.remove();
    delete (this.game as any).coralCrownHeist;
  }
}

function cyl(r: number, h: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r * 1.15, h, 12).toNonIndexed();
  g.translate(x, y, z);
  return paint(g, hex);
}
