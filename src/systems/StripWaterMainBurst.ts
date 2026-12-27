/**
 * S3674 - Neon Strip water main burst: the jet owns the pavement at z = -328.
 * The jet is the pump - a barrel only fills while the burst jet sweeps it, so
 * you fill on the sweep, not on the gauge. One broken main on the pavement
 * 12 m south of street z = -328 at (260, -340), a sweeping jet and 6 barrels.
 * Auto-starts every 6 real minutes for 60-90 s. Hold 1 s to fill a barrel
 * only while the jet sweeps it for PAY.petty; a dry fill costs 10 s. Six
 * sweep fills bank PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 260, CZ = -340;
const PIPE_Z = CZ + 1.2; // -338.8, just south of the kerb
const BARREL_Z = CZ - 1.5; // -341.5
const NEAR = 300;
const NEED = 6;
const AUTO_EVERY = 360; // 6 real minutes

function tint(geo: THREE.BufferGeometry, hex: number) {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  parts.push(tint(g, hex));
}

function cyl(parts: THREE.BufferGeometry[], r: number, len: number, x: number, y: number, z: number, rx: number, ry: number, rz: number, hex: number) {
  const g = new THREE.CylinderGeometry(r, r, len, 10).toNonIndexed();
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  parts.push(tint(g, hex));
}

export class StripWaterMainBurst implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private jetGroup = new THREE.Group();
  private pipeMesh: THREE.Mesh | null = null;
  private barrelMesh: THREE.Mesh | null = null;
  private barrelGeo: THREE.BufferGeometry | null = null;
  private ring: InstHandle;
  private puddle: InstHandle;
  private ped: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: BARREL_Z, color: '#35e0ff', size: 8 };
  private disposed = false;

  private live = false;
  private timeLeft = 0;
  private liveT = 0;
  private sweepAcc = 0;
  private period = 4.2;
  private jetAngle = 0;
  private swept = new Set<number>();
  private filled: boolean[] = [false, false, false, false, false, false];
  private fillCount = 0;
  private ringIdx = -1;
  private nextAuto = 0;

  constructor(private game: Game) {
    (game as any).stripWaterMainBurst = this;
    this.nextAuto = game.time + 60;
    this.group.name = 'strip-water-main-burst';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: BARREL_Z, scale: 1.6, color: 0x35e0ff, owner: this.group });
    this.puddle = inst.add('disc', { x: CX, y: 0.04, z: PIPE_Z - 4, scale: 1.8, color: 0x35b8e8, owner: this.group });
    this.ring.setVisible(false);
    this.puddle.setVisible(false);
    this.makePed();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    props.add(this.group, 'neon', { x: CX, y: 3.2, z: CZ - 4.5, text: 'WATER', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 4.5, z: CZ - 3, color: 0xffd98a });
    props.add(this.group, 'cones', { x: CX + 6.5, z: CZ + 2.5, color: 0xd8572a });

    // Burst pipe: one merged mesh - main along x, riser, flange and a split end.
    const pp: THREE.BufferGeometry[] = [];
    cyl(pp, 0.32, 5.4, 0, 0.32, PIPE_Z, 0, 0, Math.PI / 2, 0x7a828c);
    cyl(pp, 0.22, 1.1, -1.4, 0.9, PIPE_Z, 0, 0, 0, 0x9aa2ac);
    cyl(pp, 0.4, 0.16, 0, 0.32, PIPE_Z, 0, 0, Math.PI / 2, 0x565e66);
    box(pp, 1.0, 0.7, 1.0, 2.2, 0.35, PIPE_Z, 0xb0432a);
    box(pp, 1.1, 0.14, 1.1, 2.2, 0.78, PIPE_Z, 0x8a3320);
    box(pp, 0.8, 0.5, 0.9, -2.3, 0.25, PIPE_Z, 0x4a5158);
    const pipeGeo = mergeGeometries(pp, false);
    pp.forEach((g) => g.dispose());
    if (pipeGeo) {
      this.pipeMesh = new THREE.Mesh(pipeGeo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.55 }));
      this.pipeMesh.position.x = CX;
      this.pipeMesh.castShadow = false; this.pipeMesh.receiveShadow = true;
      this.pipeMesh.matrixAutoUpdate = false; this.pipeMesh.updateMatrix();
      this.group.add(this.pipeMesh);
    }
    this.jetGroup.position.set(CX, 0.9, PIPE_Z);
    this.group.add(this.jetGroup);
    this.rebuildJet();
    this.rebuildBarrels();
  }

  private makePed() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.53));
      m.object.position.set(CX + 3.6, 0, CZ + 0.4);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { /* ped is dressing only */ }
  }

  /** Sweeping jet: one merged mesh (cone, core and droplets) along local -z, up-tilted. */
  private rebuildJet() {
    const parts: THREE.BufferGeometry[] = [];
    const jet = new THREE.CylinderGeometry(0.09, 0.5, 6.4, 10).toNonIndexed();
    jet.rotateX(-Math.PI / 2 + 0.38); // top points up and along -z
    jet.translate(0, 1.15, -3.0);
    parts.push(tint(jet, 0x5fd4ff));
    const core = new THREE.CylinderGeometry(0.05, 0.22, 5.2, 8).toNonIndexed();
    core.rotateX(-Math.PI / 2 + 0.38);
    core.translate(0, 1.0, -2.5);
    parts.push(tint(core, 0xd8f4ff));
    for (let i = 0; i < 10; i++) {
      const d = 1.2 + i * 0.55;
      const s = new THREE.SphereGeometry(0.11 + (i % 3) * 0.035, 8, 6).toNonIndexed();
      s.translate((i % 2 ? -1 : 1) * 0.16 * (i % 3), 0.45 + d * 0.42, -d);
      parts.push(tint(s, 0x9fe8ff));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.3, transparent: true, opacity: 0.85 }));
    mesh.castShadow = false;
    mesh.visible = false;
    mesh.name = 'burst-jet';
    this.jetGroup.add(mesh);
  }

  private rebuildBarrels() {
    if (this.barrelMesh) { this.group.remove(this.barrelMesh); this.barrelMesh = null; }
    if (this.barrelGeo) { this.barrelGeo.dispose(); this.barrelGeo = null; }
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < NEED; i++) {
      const x = CX - 7.5 + i * 3;
      const full = this.filled[i];
      const body = new THREE.CylinderGeometry(0.46, 0.46, 1.05, 12).toNonIndexed();
      body.translate(x, 0.53, BARREL_Z);
      parts.push(tint(body, full ? 0x1f7ec2 : 0xc8432a));
      const top = new THREE.CylinderGeometry(0.47, 0.47, 0.08, 12).toNonIndexed();
      top.translate(x, full ? 1.08 : 1.02, BARREL_Z);
      parts.push(tint(top, full ? 0x9fe0ff : 0x8a2f1c));
      const band = new THREE.CylinderGeometry(0.48, 0.48, 0.12, 12).toNonIndexed();
      band.translate(x, 0.55, BARREL_Z);
      parts.push(tint(band, full ? 0x35e0ff : 0xf0b01c));
      const foot = new THREE.CylinderGeometry(0.5, 0.5, 0.1, 12).toNonIndexed();
      foot.translate(x, 0.05, BARREL_Z);
      parts.push(tint(foot, 0x33393f));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.barrelGeo = geo;
    this.barrelMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 }));
    this.barrelMesh.castShadow = false; this.barrelMesh.receiveShadow = true;
    this.group.add(this.barrelMesh);
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.timeLeft = 60 + Math.floor(Math.random() * 31);
    this.liveT = 0;
    this.sweepAcc = 0;
    this.period = (this.game as any).weather?.raining === true ? 3.2 : 4.2;
    this.filled = [false, false, false, false, false, false];
    this.fillCount = 0;
    this.swept.clear();
    this.ringIdx = -1;
    this.jetGroup.visible = true;
    for (const m of this.jetGroup.children) m.visible = true;
    this.rebuildBarrels();
    this.game.bus.emit('mission', { kind: 'start', id: 'strip-water-main-burst', text: 'Fill barrels on the jet sweep' });
    this.game.hud.toast('WATER MAIN BURST', 'Fill a barrel only while the jet sweeps it');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.jetGroup.visible = false;
    this.swept.clear();
    this.filled = [false, false, false, false, false, false];
    this.fillCount = 0;
    this.ringIdx = -1;
    this.rebuildBarrels();
    this.setHud('');
    this.nextAuto = this.game.time + AUTO_EVERY;
  }

  busy(): boolean { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, swept: [...this.swept], filled: this.fillCount, timeLeft: +this.timeLeft.toFixed(1), period: this.period };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  /** 10 Hz: which unfilled barrels lie within 1.4 m of the jet ray. */
  private sweepCheck() {
    this.swept.clear();
    const dx = Math.sin(this.jetAngle), dz = -Math.cos(this.jetAngle);
    for (let i = 0; i < NEED; i++) {
      if (this.filled[i]) continue;
      const bx = CX - 7.5 + i * 3 - CX, bz = BARREL_Z - PIPE_Z;
      const along = bx * dx + bz * dz;
      if (along <= 0) continue;
      const perp = Math.abs(bx * dz - bz * dx);
      if (perp < 1.4) this.swept.add(i);
    }
    if (this.swept.size && this.ringIdx !== Math.min(...this.swept)) {
      this.ringIdx = Math.min(...this.swept);
      this.ring.set(CX - 7.5 + this.ringIdx * 3, 0.06, BARREL_Z, 1.6);
      this.ring.setColor(0x35e0ff);
      this.ring.setVisible(true);
    } else if (!this.swept.size) {
      this.ringIdx = -1;
      this.ring.setVisible(false);
    }
    this.puddle.set(CX + dx * 7.5, 0.04, PIPE_Z + dz * 7.5, 1.8);
  }

  private fillBarrel(idx: number) {
    if (!this.live || this.disposed || idx < 0 || idx >= NEED || this.filled[idx]) return;
    if (this.swept.has(idx)) {
      this.filled[idx] = true;
      this.fillCount++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sweep fill' });
      this.game.hud.toast(`SWEEP FILL ${this.fillCount}/${NEED}`, `+${PAY.petty} dollars - caught the jet`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX - 7.5 + idx * 3, 1, BARREL_Z) });
      this.rebuildBarrels();
      this.sweepCheck();
      if (this.fillCount >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'burst banked' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'strip-water-main-burst' });
        this.game.hud.toast('BURST BANKED', `+${PAY.job} dollars - all six on the sweep`);
        this.stop();
      }
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('DRY FILL', '-10 seconds - wait for the jet to sweep this barrel');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.45, position: new THREE.Vector3(CX - 7.5 + idx * 3, 1, BARREL_Z) });
      if (this.timeLeft <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'strip-water-main-burst' });
        this.game.hud.toast('PIPE SEALED', 'Out of time - next burst in 6 minutes');
        this.stop();
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (!this.live && this.game.time >= this.nextAuto) this.start();
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    if (!this.hud) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef4ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.hud.style.display = 'none';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    if (this.ped && dx * dx + dz * dz < 14400) this.ped.update(dt);
    if (!this.live) {
      this.ring.setVisible(false);
      this.puddle.setVisible(false);
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'strip-water-main-join', x: CX, y: 1, z: CZ, r: 6, priority: 4,
          label: `Join the burst - ${NEED} barrels on the sweep`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.puddle.setVisible(true);
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'strip-water-main-burst' });
      this.game.hud.toast('PIPE SEALED', 'Out of time - next burst in 6 minutes');
      this.stop();
      return;
    }
    this.liveT += dt;
    this.jetAngle = Math.sin((this.liveT % this.period) / this.period * Math.PI * 2) * 1.15;
    this.jetGroup.rotation.y = this.jetAngle;
    this.sweepAcc += dt;
    if (this.sweepAcc >= 0.1) { this.sweepAcc = 0; this.sweepCheck(); }
    this.setHud(`WATER BURST ${this.fillCount}/${NEED} on the sweep - ${this.swept.size ? 'JET HERE - fill now!' : 'watch the jet'} - ${Math.ceil(this.timeLeft)} s`);
    if (this.game.frameBlips && dx * dx + dz * dz < 90000) this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead) {
      let best = -1, bestD = 12.25;
      for (let i = 0; i < NEED; i++) {
        if (this.filled[i]) continue;
        const d = (p.x - (CX - 7.5 + i * 3)) ** 2 + (p.z - BARREL_Z) ** 2;
        if (d < bestD) { bestD = d; best = i; }
      }
      if (best >= 0) {
        (this.game as any).interact?.offer({
          id: 'strip-water-main-fill', x: CX - 7.5 + best * 3, y: 1, z: BARREL_Z, r: 3.5, priority: 5, hold: 1,
          label: this.swept.has(best) ? `FILL ON THE SWEEP - ${this.fillCount}/${NEED}` : `DRY BARREL - wait for the jet (${this.fillCount}/${NEED})`,
          act: () => this.fillBarrel(best),
        });
      }
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.live = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.ring.remove();
    this.puddle.remove();
    if (this.pipeMesh) this.pipeMesh.geometry.dispose();
    if (this.barrelGeo) this.barrelGeo.dispose();
    for (const m of this.jetGroup.children) (m as THREE.Mesh).geometry?.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).stripWaterMainBurst;
  }
}
