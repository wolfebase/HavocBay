/**
 * S986 Crystal Cave Gem Run - shine bright, get out before the bats.
 * A surface shaft at (-52, 340) drops to a local cave kit with floor at
 * y=-12 and 4 crystal clusters (-52, 9, 71, 133). The merged fallback
 * chamber kit is always built here, so the run works with or without
 * CrystalCaves (whose own chambers stay at z=369).
 * 10:00-18:00 an interact.offer starts a 4-minute run: 4 blipped clusters in
 * order, hold to work 1.5 s at each to cut a gem (PAY.petty each, +25% while
 * wanted), finishing pays PAY.big. A bat marker circles the current cluster;
 * touched within 3 m costs 10 s. One bat marker, one ring, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { goThrough } from './belowGround';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { props } from '../render/PropKit';

const CX = -52, CZ = 340;
const FLOOR = -12;
const NEAR = 400;
const DURATION = 240;
const HOLD_S = 1.5;
const WORK_R = 5;
const START_R = 7;
const BAT_R = 3;
const BAT_COST = 10;
const OPEN_H = 10, CLOSE_H = 18;
const COOLDOWN = 30;

const CLUSTERS: readonly (readonly [number, number])[] = [
  [-52, 340], [9, 342], [71, 338], [133, 341],
];

export class CrystalCaveGemRun implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring!: InstHandle;
  private bat!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#7fffe9', size: 10 };
  private clusterMeshes: THREE.Mesh[] = [];
  private clusterMats: THREE.MeshStandardMaterial[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private batCd = 0;
  private batAngle = 0;
  private pollT = 0;
  private cavesSeen = false;
  private fallbackBuilt = false;
  private pulseT = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).crystalCaveGemRun = this;
    this.group.name = 'crystal-cave-gem-run';
    this.dynGroup.name = 'crystal-cave-gem-run-dyn';
    this.dynGroup.visible = false;
    this.cavesSeen = !!this.game.feature?.('CrystalCaves');
    this.buildFallback();
    this.buildClusters();
    props.add(this.group, 'neon', { x: CX, y: 3.2, z: CZ + 3.2, text: 'GEM CAVE', color: 0x7fffe9 });
    props.add(this.group, 'sign', { x: CX, y: 1.6, z: CZ + 3.4, text: 'GEM RUN\n10:00-18:00', color: 0x2fd8c0 });
    props.add(this.group, 'lamp', { x: CX - 4, z: CZ + 4, color: 0x7fffe9 });
    props.add(this.group, 'crates', { x: CX + 4.5, z: CZ + 4, rotY: 0.3 });
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: FLOOR + 0.05, z: CZ, scale: 3, color: 0x7fffe9, owner: this.dynGroup, visible: false });
    this.bat = inst.add('sphere', { x: CX, y: -10.3, z: CZ, sx: 0.35, sy: 0.28, sz: 0.45, color: 0x6a3aa8, owner: this.dynGroup, visible: false });
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#b8fff0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dynGroup.visible,
      state: this.state,
      cut: this.idx,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(),
      cavesSeen: this.cavesSeen,
      fallbackBuilt: this.fallbackBuilt,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private buildFallback() {
    this.fallbackBuilt = true;
    const parts: THREE.BufferGeometry[] = [];
    const paint = (g: THREE.BufferGeometry, hex: number) => {
      const c = new THREE.Color(hex);
      const n = g.attributes.position.count;
      const a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      return g;
    };
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) =>
      paint(new THREE.BoxGeometry(sx, sy, sz).toNonIndexed().translate(x, y, z), hex);
    const mid = (FLOOR + -8.5) / 2;
    for (const [x, z] of CLUSTERS) {
      parts.push(box(x, FLOOR - 0.1, z, 14, 0.2, 12, 0x6b6250));
      parts.push(box(x, -8.4, z, 14, 0.2, 12, 0x4a4a52));
      parts.push(box(x, mid, z - 6.1, 14, 3.5, 0.3, 0x4a4a52));
      parts.push(box(x, mid, z + 6.1, 14, 3.5, 0.3, 0x4a4a52));
    }
    const spanX = (CLUSTERS[CLUSTERS.length - 1][0] - CLUSTERS[0][0]) + 14;
    parts.push(box((CLUSTERS[0][0] + CLUSTERS[CLUSTERS.length - 1][0]) / 2, FLOOR - 0.1, CZ, spanX, 0.2, 8, 0x6b6250));
    parts.push(box((CLUSTERS[0][0] + CLUSTERS[CLUSTERS.length - 1][0]) / 2, -8.4, CZ, spanX, 0.2, 8, 0x4a4a52));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.95 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildClusters() {
    for (const [x, z] of CLUSTERS) {
      const geo = new THREE.OctahedronGeometry(0.55, 0).scale(1, 1.9, 1);
      this.geos.push(geo);
      const m = mats.unique({ color: 0x7fffe9, emissive: 0x2fd8c0, emissiveIntensity: 1.4, roughness: 0.25, metalness: 0.1 });
      this.clusterMats.push(m);
      const mesh = new THREE.Mesh(geo, m);
      mesh.position.set(x, FLOOR + 0.6, z);
      mesh.castShadow = false;
      mesh.visible = false;
      this.dynGroup.add(mesh);
      this.clusterMeshes.push(mesh);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private snd(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5 }); } catch { /* optional */ }
  }

  private startRun() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('CAVES QUIET', `Gem runs run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.state = 'active';
    this.idx = 0;
    this.timeLeft = DURATION;
    this.batCd = 0;
    this.batAngle = 0;
    this.dynGroup.visible = true;
    this.clusterMeshes.forEach((m) => { m.visible = true; });
    this.clusterMats.forEach((m) => { m.emissiveIntensity = 1.4; });
    this.markCluster();
    this.game.bus.emit('crime', { kind: 'crystal-cave-gem-run', heat: 50, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(30);
    this.game.bus.emit('mission', { kind: 'start', id: 'crystal-cave-gem-run', text: 'Cut 4 gems from the crystal clusters' });
    goThrough(this.game, new THREE.Vector3(CLUSTERS[0][0], FLOOR + 0.5, CLUSTERS[0][1]));
    this.game.hud.toast('GEM RUN', 'Down the shaft - cut 4 gems in 4 minutes, dodge the bats');
    this.snd('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private markCluster() {
    const [x, z] = CLUSTERS[this.idx];
    this.ring.set(x, FLOOR + 0.05, z, 3);
    this.ring.setVisible(true);
    this.blip.x = x; this.blip.z = z;
  }

  private cutGem() {
    if (this.state !== 'active') return;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.clusterMeshes[this.idx].visible = false;
    this.clusterMats[this.idx].emissiveIntensity = 0;
    this.idx++;
    this.game.bus.emit('cash', { amount: pay, reason: 'cut crystal gem' });
    this.game.bus.emit('crime', { kind: 'crystal-cave-gem-run', heat: 15, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(10);
    this.game.hud.toast(`GEM ${this.idx}/4 CUT`, wanted ? `Wanted bonus - +${pay} dollars` : `+${pay} dollars`);
    this.snd('/assets/audio/kenney-interface-sounds/success_001.ogg');
    if (this.idx >= CLUSTERS.length) this.finish(true);
    else this.markCluster();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'crystal cave gem run complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'crystal-cave-gem-run' });
      this.game.hud.toast('GEM RUN COMPLETE', `All 4 gems - bonus +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crystal-cave-gem-run' });
      this.game.hud.toast('GEM RUN FAILED', why || 'Out of time');
    }
    this.clusterMeshes.forEach((m) => { m.visible = false; });
    this.dynGroup.visible = false;
    this.ring.setVisible(false);
    this.bat.setVisible(false);
    this.cooldown = COOLDOWN;
    this.setHud('');
    if (this.game.player.position.y < -1) this.game.player.teleport(new THREE.Vector3(CX, 0.5, CZ));
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.batCd > 0) this.batCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    this.pollT -= dt;
    if (this.pollT <= 0) {
      this.pollT = 0.25;
      try { this.cavesSeen = !!this.game.feature('CrystalCaves'); } catch { this.cavesSeen = false; }
      if (!this.cavesSeen && !this.fallbackBuilt) this.buildFallback();
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    const underground = p.y < -2;

    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the bats drove you out'); return; }
      const [lx, lz] = CLUSTERS[this.idx];
      const wanted = this.game.wanted.level > 0;
      const mins = Math.floor(Math.max(0, this.timeLeft) / 60);
      const secs = String(Math.floor(Math.max(0, this.timeLeft) % 60)).padStart(2, '0');
      this.setHud(`GEM ${this.idx + 1}/4 - ${mins}:${secs} left${wanted ? ' - wanted +25%' : ''} - ${Math.round(Math.hypot(p.x - lx, p.z - lz))}m - finish pays ${PAY.big} dollars`);
      this.blip.x = lx; this.blip.z = lz;
      this.game.frameBlips.push(this.blip);
      if (camFar) return;
      this.group.visible = true;
      this.dynGroup.visible = true;
      // Bat circles the current cluster once per loop, at cave air height.
      this.batAngle += dt * 0.9;
      const bx = lx + Math.cos(this.batAngle) * 3.4;
      const bz = lz + Math.sin(this.batAngle) * 2.4;
      const by = -10.3 + Math.sin(this.game.time * 3.2) * 0.25;
      this.bat.setTRS(bx, by, bz, 0.35, 0.28, 0.45);
      this.bat.setVisible(true);
      if (this.batCd <= 0 && Math.hypot(p.x - bx, p.y - by, p.z - bz) < BAT_R) {
        this.batCd = 3;
        this.timeLeft = Math.max(0, this.timeLeft - BAT_COST);
        this.game.wanted.addHeat(20);
        this.game.hud.toast('BAT STRIKE', `-${BAT_COST} seconds - keep moving`);
        this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg');
      }
      this.pulseT += dt;
      const pulse = 1.2 + Math.sin(this.pulseT * 4) * 0.5;
      for (let i = this.idx; i < this.clusterMats.length; i++) this.clusterMats[i].emissiveIntensity = pulse;
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && underground && Math.hypot(p.x - lx, p.z - lz) < WORK_R) {
        inter.offer({
          id: 'crystal-cave-gem-cut', x: lx, y: FLOOR + 1, z: lz, r: WORK_R, priority: 8, hold: HOLD_S,
          label: `Hold to cut gem ${this.idx + 1}/4 - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
          act: () => this.cutGem(),
        });
      }
      return;
    }

    if (camFar) { this.group.visible = false; this.dynGroup.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.dynGroup.visible = false;
    if (this.cooldown > 0 || !this.hoursOpen()) {
      this.setHud(this.hoursOpen() ? `GEM RUN - cooling down (${Math.ceil(this.cooldown)}s)` : `GEM RUNS ${OPEN_H}:00-${CLOSE_H}:00 - the caves rest`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
        inter.offer({
          id: 'crystal-cave-gem-closed', x: CX, y: 1, z: CZ, r: START_R, priority: 3,
          label: this.hoursOpen() ? 'Gem run is cooling down' : `Gem runs ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.game.hud.toast('CAVES QUIET', `Gem runs run ${OPEN_H}:00-${CLOSE_H}:00`),
        });
      }
      return;
    }
    this.setHud(`GEM RUN - cut 4 gems below the shaft here, finish pays ${PAY.big} dollars`);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({
        id: 'crystal-cave-gem-start', x: CX, y: 1, z: CZ, r: START_R, priority: 4,
        label: `Start gem run - 4 gems, finish pays ${PAY.big} dollars`,
        act: () => this.startRun(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    if (this.state === 'active') this.state = 'idle';
    this.dynGroup.visible = false;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    for (const m of this.clusterMats) m.dispose();
    this.ring.remove();
    this.bat.remove();
    this.hud?.remove();
    delete (this.game as any).crystalCaveGemRun;
  }
}
