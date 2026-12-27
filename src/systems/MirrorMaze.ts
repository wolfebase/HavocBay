import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 312, CZ = 448;
const NEAR = 300;
const RUN_SECS = 240;
const OPEN_H = 12, CLOSE_H = 20;

// Four mirror halls in the beach park around (312, 448). The centre hall is
// the show spot; the others are 24-44 m away so a flipped route is a walk.
// Kept inside the park (259-315 x, 423-479 z), clear of the fountain and
// WakeboardSchool, which sit at the park's west edge.
const HALLS: ReadonlyArray<{ x: number; z: number }> = [
  { x: 312, z: 448 },
  { x: 304, z: 424 },
  { x: 304, z: 472 },
  { x: 276, z: 468 },
];
const ACCENT = 0x35e0ff;

interface Ped {
  model: CharacterModel | null;
  x: number; z: number;
  tx: number; tz: number;
  homeX: number; homeZ: number;
  yaw: number;
}

export class MirrorMaze implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private glassMat = mats.uniqueBasic({ color: 0xaee9ff, transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide });
  private frameMat = mats.std({ color: 0xd8a94a, roughness: 0.35, metalness: 0.7 });
  private ring: InstHandle;
  private ghost: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private stage = 0;
  private caught = 0;
  private left = RUN_SECS;
  private read = false;
  private tickAcc = 0;
  private ghostX = 0; private ghostZ = 0;
  private lastGhostX = 1e9; private lastGhostZ = 1e9;
  private cityPeds = 0;
  private rival: Ped | null = null;
  private decoy: Ped | null = null;

  constructor(private game: Game) {
    (game as any).mirrorMaze = this;
    this.group.name = 'mirror-maze';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    try { this.cityPeds = ((game as any).pedestrians?.peds?.length ?? 0) as number; } catch { this.cityPeds = 0; }
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.2, color: ACCENT, owner: this.group });
    this.ghost = inst.add('orb', { x: CX, y: 1.3, z: CZ, scale: 1.1, color: 0xff5ad2, owner: this.group, visible: false });
    this.makePeds();
    this.rival?.model?.setVisible(false);
    this.decoy?.model?.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aee9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    for (let i = 0; i < HALLS.length; i++) {
      const h = HALLS[i];
      props.add(this.group, 'stage', { x: h.x, z: h.z + 4, rotY: Math.PI, text: 'MIRROR', color: ACCENT });
      props.add(this.group, 'lamp', { x: h.x + 5, z: h.z });
      props.add(this.group, 'neon', { x: h.x, y: 4.2, z: h.z - 2.5, text: 'MIRROR', color: ACCENT });
    }
    this.buildMirrors();
    props.add(this.group, 'stall', { x: CX - 6, z: CZ + 2, text: 'MIRROR HALL', color: ACCENT });
    props.add(this.group, 'crates', { x: CX + 6, z: CZ + 2, rotY: 0.3, color: ACCENT });
    props.add(this.group, 'bench', { x: CX - 6, z: CZ - 2, rotY: 0.4 });
  }

  // All posts/bars share frameMat and all panes share glassMat, and neither
  // moves or hides during a run (only glassMat.opacity animates), so each
  // set merges into a single mesh: 2 meshes instead of 16.
  private buildMirrors() {
    const post = new THREE.BoxGeometry(0.18, 2.4, 0.18).toNonIndexed();
    const top = new THREE.BoxGeometry(2.1, 0.18, 0.18).toNonIndexed();
    const glass = new THREE.PlaneGeometry(1.8, 2.1).toNonIndexed();
    const frames: THREE.BufferGeometry[] = [];
    const panes: THREE.BufferGeometry[] = [];
    for (const h of HALLS) {
      const z = h.z + 1.5;
      const l = post.clone(); l.translate(h.x - 0.95, 1.2, z); frames.push(l);
      const r = post.clone(); r.translate(h.x + 0.95, 1.2, z); frames.push(r);
      const t = top.clone(); t.translate(h.x, 2.4, z); frames.push(t);
      const p = glass.clone(); p.translate(h.x, 1.2, z); panes.push(p);
    }
    post.dispose(); top.dispose(); glass.dispose();
    const frameGeo = mergeGeometries(frames, false);
    frames.forEach((g) => g.dispose());
    if (frameGeo) {
      this.geos.push(frameGeo);
      const mesh = new THREE.Mesh(frameGeo, this.frameMat);
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const paneGeo = mergeGeometries(panes, false);
    panes.forEach((g) => g.dispose());
    if (paneGeo) {
      this.geos.push(paneGeo);
      const mesh = new THREE.Mesh(paneGeo, this.glassMat);
      mesh.renderOrder = 4; mesh.userData.noBatch = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private makePeds() {
    try {
      const rival = new CharacterModel(MODELS.woman);
      rival.applyLook(randomLook('gang', true, () => 0.31));
      rival.whenReady.then(() => rival.play('idle', 0)).catch(() => {});
      this.group.add(rival.object);
      this.rival = { model: rival, x: CX, z: CZ, tx: CX, tz: CZ, homeX: CX, homeZ: CZ, yaw: 0 };
    } catch { this.rival = null; }
    try {
      const decoy = new CharacterModel(MODELS.man);
      decoy.applyLook(randomLook('worker', false, () => 0.57));
      decoy.whenReady.then(() => decoy.play('idle', 0)).catch(() => {});
      this.group.add(decoy.object);
      this.decoy = { model: decoy, x: CX, z: CZ, tx: CX, tz: CZ, homeX: CX, homeZ: CZ, yaw: 0 };
    } catch { this.decoy = null; }
  }

  busy() { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.stage = 0; this.caught = 0; this.left = RUN_SECS;
    this.read = false; this.tickAcc = 0; this.lastGhostX = 1e9;
    this.placeStage();
    this.ghost.setVisible(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'mirror-maze', text: 'Mirror maze: read the glass, walk the flipped route' });
    this.game.hud.toast('MIRROR MAZE', 'Read a mirror, then walk the opposite way - 4 rivals in 4 minutes');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
  }

  stop() { if (this.active) this.end(false); }

  private secretHall() { return HALLS[(this.stage + 2) % HALLS.length]; }

  private placeStage() {
    const mirror = HALLS[this.stage];
    const secret = this.secretHall();
    if (this.rival) {
      this.rival.homeX = secret.x; this.rival.homeZ = secret.z;
      this.rival.x = secret.x + 3; this.rival.z = secret.z; this.rival.tx = this.rival.x; this.rival.tz = this.rival.z;
      this.rival.model?.setVisible(true);
    }
    if (this.decoy) {
      this.decoy.homeX = mirror.x; this.decoy.homeZ = mirror.z;
      this.decoy.x = mirror.x - 3; this.decoy.z = mirror.z; this.decoy.tx = this.decoy.x; this.decoy.tz = this.decoy.z;
      this.decoy.model?.setVisible(true);
    }
    this.blip.x = mirror.x; this.blip.z = mirror.z;
    this.ring.set(mirror.x, 0.06, mirror.z, 3.2);
  }

  private readMirror() {
    if (!this.active || this.read) return;
    const mirror = HALLS[this.stage];
    const rx = this.rival?.x ?? this.secretHall().x;
    const rz = this.rival?.z ?? this.secretHall().z;
    // Left-right flip across the mirror plane: same z, x reflected about the mirror.
    this.ghostX = 2 * mirror.x - rx;
    this.ghostZ = rz;
    this.read = true; this.lastGhostX = 1e9;
    this.ghost.setVisible(true);
    const side = this.ghostX < mirror.x ? 'LEFT' : 'RIGHT';
    this.game.hud.toast('REFLECTION', `The glass shows ${side} - the true rival is on the ${side === 'LEFT' ? 'RIGHT' : 'LEFT'}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 }); } catch { /* no audio */ }
  }

  private wrongDash() {
    if (!this.active || !this.read) return;
    this.left = Math.max(0, this.left - 10);
    this.read = false; this.ghost.setVisible(false);
    this.game.hud.toast('ONLY A REFLECTION', '-10 seconds - walk the opposite way');
    try { this.game.wanted?.addHeat(5); } catch { /* heat is a bonus */ }
  }

  private catchRival() {
    if (!this.active || !this.read) return;
    this.caught++;
    this.read = false; this.ghost.setVisible(false);
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'mirror read catch' });
    this.game.hud.toast(`RIVAL ${this.caught}/4 CAUGHT`, `+${PAY.job} dollars - true mirror read`);
    try { this.game.wanted?.addHeat(10); } catch { /* heat is a bonus */ }
    if (this.caught >= 4) { this.end(true); return; }
    this.stage++;
    this.placeStage();
  }

  private end(ok: boolean) {
    this.active = false; this.read = false;
    this.ghost.setVisible(false);
    this.rival?.model?.setVisible(false);
    this.decoy?.model?.setVisible(false);
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'mirror maze all four' });
      this.game.hud.toast('ALL FOUR CAUGHT', `+${PAY.gig} dollars bonus`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'mirror-maze' });
    } else if (this.caught > 0) {
      this.game.hud.toast('MAZE OVER', `${this.caught} of 4 rivals caught`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'mirror-maze' });
    }
    this.setHud('');
  }

  private movePed(p: Ped, d: number) {
    const dx = p.tx - p.x, dz = p.tz - p.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.6) {
      p.tx = p.homeX + (Math.random() - 0.5) * 16;
      p.tz = p.homeZ + (Math.random() - 0.5) * 12;
      if (!p.model) return;
      p.model.locomote(0); p.model.update(d);
      return;
    }
    const speed = 2.1;
    p.x += (dx / dist) * speed * d; p.z += (dz / dist) * speed * d;
    p.yaw = Math.atan2(dx, dz);
    if (p.model) {
      p.model.object.position.set(p.x, 0, p.z);
      p.model.object.rotation.y = p.yaw;
      p.model.locomote(speed);
      p.model.update(d);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const h = this.game.gfx.timeOfDay;
    const open = h >= OPEN_H && h < CLOSE_H;
    this.glassMat.opacity = 0.72 + Math.sin(this.game.time * 2) * 0.12;

    if (!this.active) {
      this.setHud('');
      if (open && !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'mirror-maze-start', x: CX, y: 1, z: CZ, r: 7, priority: 3,
          label: 'Enter mirror maze - 4 rivals, 4 minutes',
          act: () => this.start(),
        });
      }
      return;
    }

    this.game.frameBlips.push(this.blip);
    if (this.rival) this.movePed(this.rival, d);
    if (this.decoy) this.movePed(this.decoy, d);

    if (this.read && this.rival) {
      const mirror = HALLS[this.stage];
      this.ghostX = 2 * mirror.x - this.rival.x;
      this.ghostZ = this.rival.z;
      if ((this.ghostX - this.lastGhostX) ** 2 + (this.ghostZ - this.lastGhostZ) ** 2 > 0.09) {
        this.lastGhostX = this.ghostX; this.lastGhostZ = this.ghostZ;
        this.ghost.set(this.ghostX, 1.3, this.ghostZ, 1.1);
      }
    }

    const mirror = HALLS[this.stage];
    if (!this.read && (p.x - mirror.x) ** 2 + (p.z - (mirror.z + 1.5)) ** 2 < 16) {
      (this.game as any).interact?.offer({
        id: 'mirror-read', x: mirror.x, y: 1.2, z: mirror.z + 1.5, r: 4, priority: 5,
        label: 'Read the mirror', act: () => this.readMirror(),
      });
    }
    if (this.read) {
      if ((p.x - this.ghostX) ** 2 + (p.z - this.ghostZ) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: 'mirror-wrong', x: this.ghostX, y: 1.2, z: this.ghostZ, r: 4, priority: 5,
          label: 'Dash to the reflection', act: () => this.wrongDash(),
        });
      }
      if (this.rival && (p.x - this.rival.x) ** 2 + (p.z - this.rival.z) ** 2 < 12.25) {
        (this.game as any).interact?.offer({
          id: 'mirror-catch', x: this.rival.x, y: 1.2, z: this.rival.z, r: 4, priority: 6,
          label: 'Catch the rival - true position', act: () => this.catchRival(),
        });
      }
    }

    this.tickAcc += d;
    if (this.tickAcc < 1) return;
    this.tickAcc = 0;
    this.left--;
    if (this.left <= 0) { this.end(false); return; }
    this.setHud(`MIRROR MAZE ${this.caught}/4 - ${this.left}s${this.read ? ' - reflection shown: walk the opposite way' : ' - read the mirror'}`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, stage: this.stage, caught: this.caught,
      left: this.left, read: this.read, cityPeds: this.cityPeds,
      rival: this.rival ? { x: Math.round(this.rival.x * 10) / 10, z: Math.round(this.rival.z * 10) / 10 } : null,
      ghost: this.read ? { x: Math.round(this.ghostX * 10) / 10, z: Math.round(this.ghostZ * 10) / 10 } : null,
    };
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.ring.remove(); this.ghost.remove();
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.glassMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).mirrorMaze;
  }
}
