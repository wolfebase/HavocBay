/**
 * S1152 Octopus Reef Heist - steal the pearls, dodge the arms.
 * At (-332, 578), 18:00-23:00, on foot on the rocks: start a 4-minute heist
 * at the octopus reef. 4 blipped pearl clusters in order, hold 1.5 s at each
 * to lift a cluster (PAY.petty each, +25% while wanted), finishing pays
 * PAY.heist. The octopus sweeps its arms every 25 s (a lift mid-sweep loses
 * 10 s) and a reef guard ped patrols the rocks (caught within 3 m costs 10 s).
 * SeaLife exposes dolphins/whale only - no reef API - so this builds its own
 * merged reef and octopus kit and only polls SeaLife to know the bay is alive.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -332, CZ = 578;
const NEAR = 350;
const DURATION = 240;
const HOLD_S = 1.5;
const LIFT_R = 4;
const START_R = 5;
const SWEEP_EVERY = 25;
const SWEEP_LEN = 3;
const SWEEP_COST = 10;
const SPOT_R = 3;
const SPOT_COST = 10;
const OPEN_H = 18, CLOSE_H = 23;
const COOLDOWN = 30;

const CLUSTERS: readonly (readonly [number, number])[] = [
  [CX - 8, CZ - 7], [CX + 8, CZ - 7], [CX - 8, CZ + 9], [CX + 8, CZ + 9],
];
const GUARD_WP: readonly (readonly [number, number])[] = [
  [CX - 10, CZ - 8], [CX + 10, CZ - 8], [CX + 10, CZ + 10], [CX - 10, CZ + 10],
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

export class OctopusReefHeist implements System {
  static anchor = { x: CX, z: CZ, r: 55 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private clusterMeshes: THREE.Mesh[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private arms: THREE.Group[] = [];
  private octopus: THREE.Group;
  private guard: CharacterModel | null = null;
  private guardWp = 0;
  private spotCd = 0;
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private sweepT = SWEEP_EVERY;
  private sweepLeft = 0;
  private sweeps = 0;
  private cooldown = 0;
  private pollT = 0;
  private seaSeen = false;
  private phase = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).octopusReefHeist = this;
    this.group.name = 'octopus-reef-heist';
    this.dyn.name = 'octopus-reef-heist-dyn';
    this.dyn.visible = false;
    this.octopus = new THREE.Group();
    this.octopus.position.set(CX, -0.25, CZ);
    this.buildReef();
    this.buildOctopus();
    this.buildClusters();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.dyn, visible: false });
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
      sweepIn: this.state === 'active' ? Math.ceil(this.sweepT) : 0,
      sweeping: this.sweepLeft > 0,
      sweeps: this.sweeps,
      hoursOpen: this.hoursOpen(),
      seaSeen: this.seaSeen,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private buildReef() {
    const parts: THREE.BufferGeometry[] = [];
    // Sand shelf (radius 12, at the water line), ring of dark rocks, coral
    // fans, anemones and a couple of barrels. Ground here is -0.4 and sea
    // level -0.6, so the shelf edge and the octopus sit half in the sea.
    parts.push(sph(1, CX, -0.35, CZ, 0xcbb98a, 12, 0.6, 12));
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2 + 0.3;
      parts.push(rock(CX + Math.cos(a) * 10.5, 0.5, CZ + Math.sin(a) * 9, 1.1 + (i % 3) * 0.35, i % 2 ? 0x454d53 : 0x59636b, a));
    }
    parts.push(rock(CX - 9, 0.6, CZ - 2, 1.7, 0x3e454b, 0.4));
    parts.push(rock(CX + 9, 0.6, CZ + 2, 1.7, 0x4f585f, 1.1));
    parts.push(rock(CX, 0.5, CZ - 10, 1.4, 0x55606a, 2.0));
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 + 0.9;
      const x = CX + Math.cos(a) * (7 + (i % 3) * 2), z = CZ + Math.sin(a) * (5.5 + (i % 2) * 2);
      parts.push(cone(0.55, 1.7, x, 0.85, z, [0xff5a7a, 0xff8a3d, 0x3ec98a, 0x8a5aff][i % 4], a));
      parts.push(sph(0.4, x + 0.6, 0.35, z + 0.4, 0xffe28a, 1, 0.6, 1));
    }
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + 0.15;
      parts.push(box(0.5, 0.9, 0.5, CX + Math.cos(a) * 6, 0.45, CZ + Math.sin(a) * 5.5, 0xd95f4b, a));
    }
    parts.push(box(1.1, 1.1, 1.1, CX - 5, 0.55, CZ - 11, 0x2a6fd8, 0.5));
    parts.push(box(1.1, 1.1, 1.1, CX + 5, 0.55, CZ - 11, 0xd8a02a, 0.9));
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

  private buildOctopus() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(sph(1, 0, 2.1, 0, 0x8a5aff, 2.1, 1.7, 2.1));
    parts.push(sph(1, 0, 1.1, 0, 0x6d3fd1, 2.2, 0.9, 2.2));
    parts.push(sph(0.5, -0.75, 2.6, 1.7, 0xffffff, 1, 1, 0.7));
    parts.push(sph(0.5, 0.75, 2.6, 1.7, 0xffffff, 1, 1, 0.7));
    parts.push(sph(0.22, -0.75, 2.65, 2.1, 0x111111));
    parts.push(sph(0.22, 0.75, 2.65, 2.1, 0x111111));
    parts.push(sph(0.45, 0, 1.6, 2.0, 0xffd23f, 1, 0.6, 0.5));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.55, flatShading: true }));
      mesh.castShadow = false;
      this.octopus.add(mesh);
    }
    // 8 arm pivots around the mantle; each arm is one merged tapered tube.
    for (let i = 0; i < 8; i++) {
      const pivot = new THREE.Group();
      const a = (i / 8) * Math.PI * 2;
      pivot.position.set(Math.cos(a) * 1.7, 1.1, Math.sin(a) * 1.7);
      pivot.rotation.y = -a + Math.PI / 2;
      const ap: THREE.BufferGeometry[] = [];
      const seg = new THREE.CylinderGeometry(0.16, 0.3, 3.4, 8).toNonIndexed();
      seg.rotateZ(-Math.PI / 2); seg.translate(1.7, 0, 0);
      ap.push(paint(seg, i % 2 ? 0x9d6cff : 0x7d4be0));
      ap.push(sph(0.24, 3.45, 0, 0, 0xd9b8ff, 1, 0.7, 1));
      const ago = mergeGeometries(ap, false);
      ap.forEach((g) => g.dispose());
      if (ago) {
        this.geos.push(ago);
        const arm = new THREE.Mesh(ago, mats.std({ vertexColors: true, roughness: 0.6, flatShading: true }));
        arm.castShadow = false;
        pivot.add(arm);
      }
      this.octopus.add(pivot);
      this.arms.push(pivot);
    }
    this.group.add(this.octopus);
  }

  private buildClusters() {
    CLUSTERS.forEach(([x, z], ci) => {
      const parts: THREE.BufferGeometry[] = [];
      parts.push(sph(1, x, 0.45, z, 0x8a93a0, 1.7, 0.7, 1.4));
      parts.push(sph(1, x + 1.5, 0.4, z - 0.6, 0x6f7784, 1.2, 0.6, 1));
      parts.push(sph(1, x - 1.5, 0.4, z + 0.6, 0x9aa2ad, 1.2, 0.6, 1));
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * Math.PI * 2 + ci * 0.7;
        parts.push(sph(0.28, x + Math.cos(a) * 1.3, 0.9 + (i % 2) * 0.25, z + Math.sin(a) * 1.0, 0xfff6d8, 1, 0.85, 1));
      }
      parts.push(sph(0.34, x, 1.25, z, 0xffe28a));
      const merged = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!merged) return;
      this.geos.push(merged);
      const m = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.3, metalness: 0.25, flatShading: true }));
      m.castShadow = false; m.visible = false;
      this.dyn.add(m);
      this.clusterMeshes.push(m);
    });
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
    this.sweepT = SWEEP_EVERY;
    this.sweepLeft = 0;
    this.sweeps = 0;
    this.spotCd = 0;
    this.dyn.visible = true;
    this.clusterMeshes.forEach((m) => { m.visible = true; });
    this.spawnGuard();
    this.markCluster();
    this.game.bus.emit('crime', { kind: 'octopus-reef-heist', heat: 60, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(40);
    this.game.bus.emit('mission', { kind: 'start', id: 'octopus-reef-heist', text: 'Lift 4 pearl clusters before the octopus sweeps you' });
    this.game.hud.toast('REEF HEIST STARTED', '4 pearl clusters, 4 minutes - watch the arm sweep');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnGuard() {
    if (this.guard) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.53));
      m.object.position.set(GUARD_WP[0][0], 0, GUARD_WP[0][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.guard = m;
    } catch { this.guard = null; }
  }

  private markCluster() {
    const [x, z] = CLUSTERS[this.idx];
    this.ring.set(x, 0.06, z, 3.5);
    this.ring.setVisible(true);
    this.blip.x = x; this.blip.z = z;
  }

  private liftPearl() {
    if (this.state !== 'active') return;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    const m = this.clusterMeshes[this.idx];
    if (m) m.visible = false;
    this.idx++;
    this.game.bus.emit('cash', { amount: pay, reason: 'octopus reef pearl cluster' });
    this.game.bus.emit('crime', { kind: 'octopus-reef-heist', heat: 15, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(10);
    if (this.sweepLeft > 0) {
      this.timeLeft = Math.max(0, this.timeLeft - SWEEP_COST);
      this.game.hud.toast(`PEARL ${this.idx}/4 LIFTED MID-SWEEP`, `-${SWEEP_COST} seconds - +${pay} dollars`);
    } else {
      this.game.hud.toast(`PEARL CLUSTER ${this.idx}/4 LIFTED`, wanted ? `Wanted bonus - +${pay} dollars` : `+${pay} dollars`);
    }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= CLUSTERS.length) this.finish(true);
    else this.markCluster();
  }

  private doSweep() {
    this.sweeps++;
    this.sweepLeft = SWEEP_LEN;
    this.game.shake = Math.max(this.game.shake, 0.05);
    this.game.hud.toast('OCTOPUS ARM SWEEP!', `Arms sweeping for ${SWEEP_LEN}s - lifting now costs ${SWEEP_COST}s`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMining_000.ogg', { volume: 0.6 }); } catch { /* optional */ }
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'octopus reef heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'octopus-reef-heist' });
      this.game.hud.toast('REEF HEIST BANKED', `All 4 pearl clusters - bonus +${PAY.heist} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'octopus-reef-heist' });
      this.game.hud.toast('REEF HEIST FAILED', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    if (this.guard) { this.group.remove(this.guard.object); this.guard = null; }
    this.clusterMeshes.forEach((m) => { m.visible = false; });
    this.dyn.visible = false;
    this.ring.setVisible(false);
    this.sweepLeft = 0;
  }

  private updateGuard(dt: number) {
    const g = this.guard;
    if (!g) return;
    const [tx, tz] = GUARD_WP[this.guardWp];
    const o = g.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist >= 1.2) {
      const speed = 1.6;
      o.position.x += (dx / dist) * speed * dt;
      o.position.z += (dz / dist) * speed * dt;
      o.rotation.y = Math.atan2(dx, dz);
      try { g.play('walk', 0); } catch { /* clip loading */ }
    } else {
      this.guardWp = (this.guardWp + 1) % GUARD_WP.length;
      try { g.play('idle', 0); } catch { /* clip loading */ }
    }
    if (this.spotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < SPOT_R) {
      this.spotCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      this.game.wanted.addHeat(25);
      this.game.hud.toast('CAUGHT BY REEF GUARD', `-${SPOT_COST} seconds`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  private animateOctopus(dt: number) {
    this.phase += dt * (this.sweepLeft > 0 ? 7 : 1.6);
    this.octopus.position.y = -0.25 + Math.sin(this.phase * 0.6) * 0.12;
    this.octopus.rotation.y = Math.sin(this.phase * 0.15) * 0.4;
    for (let i = 0; i < this.arms.length; i++) {
      const arm = this.arms[i];
      const wave = Math.sin(this.phase + i * 0.9) * (this.sweepLeft > 0 ? 0.55 : 0.22);
      arm.rotation.z = 0.25 + wave;
      arm.rotation.x = Math.cos(this.phase * 0.8 + i * 1.3) * (this.sweepLeft > 0 ? 0.4 : 0.12);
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
      this.seaSeen = !!this.game.feature('SeaLife');
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;

    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the tide took the reef'); return; }
      if (this.sweepLeft > 0) this.sweepLeft -= dt;
      else {
        this.sweepT -= dt;
        if (this.sweepT <= 0) { this.sweepT = SWEEP_EVERY; this.doSweep(); }
      }
      const [lx, lz] = CLUSTERS[this.idx];
      const wanted = this.game.wanted.level > 0;
      this.setHud(`PEARL ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left - ${this.sweepLeft > 0 ? 'ARMS SWEEPING!' : `sweep in ${Math.ceil(this.sweepT)}s`}${wanted ? ' - wanted +25%' : ''}`);
      this.blip.x = lx; this.blip.z = lz;
      if (camFar) return;
      this.dyn.visible = true;
      this.game.frameBlips.push(this.blip);
      this.animateOctopus(dt);
      this.updateGuard(dt);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - lx, p.z - lz) < LIFT_R) {
        inter.offer({
          id: 'octopus-reef-heist', x: lx, y: 1, z: lz, r: LIFT_R, priority: 8, hold: HOLD_S,
          label: `Hold to lift pearl cluster ${this.idx + 1}/4 - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
          act: () => this.liftPearl(),
        });
      }
      return;
    }

    if (camFar) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.animateOctopus(dt);
    const open = this.hoursOpen();
    this.setHud(open
      ? (this.cooldown > 0 ? `OCTOPUS REEF - next heist in ${Math.ceil(this.cooldown)}s` : `OCTOPUS REEF - lift 4 pearl clusters, bank ${PAY.heist} dollars`)
      : `PEARL HEISTS ${OPEN_H}:00-${CLOSE_H}:00`);
    const inter = (this.game as any).interact;
    if (!inter || this.game.player.vehicle || Math.hypot(p.x - CX, p.z - CZ) >= START_R) return;
    if (open && this.cooldown <= 0) {
      inter.offer({
        id: 'octopus-reef-start', x: CX, y: 1, z: CZ, r: START_R, priority: 5, hold: 1,
        label: `Start pearl heist - 4 clusters, bank ${PAY.heist} dollars`,
        act: () => this.start(),
      });
    } else {
      inter.offer({
        id: 'octopus-reef-closed', x: CX, y: 1, z: CZ, r: START_R, priority: 3,
        label: open ? 'Next heist is restocking' : `Pearl heists ${OPEN_H}:00-${CLOSE_H}:00`,
        act: () => this.game.hud.toast('REEF CLOSED', `Pearl heists run ${OPEN_H}:00-${CLOSE_H}:00`),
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
    this.hud?.remove();
    delete (this.game as any).octopusReefHeist;
  }
}
