import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = -152, CZ = 460;
const NEAR = 300;
const N_SHARDS = 12;
const NEED = 6;
const HUNT_T = 150;
const CORAL = 0xff6a5a, TURQ = 0x35d8ff, SAND = 0xe8d9a8, WOOD = 0x8a5a34, DARK = 0x24313a;
const SHARD_COLS = [0x7fe8ff, 0xff8a7a, 0xffe27a, 0x8dff9a, 0xff9ad5, 0xb8a8ff, 0xff6a5a, 0x35d8ff];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0, rz = 0) {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  if (ry) n.rotateY(ry);
  if (rz) n.rotateZ(rz);
  n.translate(x, y, z);
  const cnt = n.getAttribute('position').count, col = new THREE.Color(hex), a = new Float32Array(cnt * 3);
  for (let i = 0; i < cnt; i++) { a[i * 3] = col.r; a[i * 3 + 1] = col.g; a[i * 3 + 2] = col.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  parts.push(n);
}
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0, rz = 0) {
  part(parts, new THREE.BoxGeometry(w, h, d), hex, x, y, z, ry, rz);
}
function cyl(parts: THREE.BufferGeometry[], r: number, h: number, x: number, y: number, z: number, hex: number, seg = 10) {
  part(parts, new THREE.CylinderGeometry(r, r, h, seg), hex, x, y, z);
}
function cone(parts: THREE.BufferGeometry[], r: number, h: number, x: number, y: number, z: number, hex: number) {
  part(parts, new THREE.ConeGeometry(r, h, 12), hex, x, y, z);
}
function merged(parts: THREE.BufferGeometry[], mat: THREE.Material) {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  return mesh;
}

export class SunsetSandGlassHunt implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private disposed = false;
  private live = false;
  private tLeft = 0;
  private found = 0;
  private sweepZ = CZ - 12;
  private sweepDir = 1;
  private lastSweepZ = NaN;
  private lastGlow = NaN;
  private lastHud = '';
  private px: number[] = [];
  private pz: number[] = [];
  private taken: boolean[] = [];
  private colored: boolean[] = [];
  private front: THREE.Mesh | null = null;
  private accent: THREE.Mesh | null = null;
  private sweep: THREE.Mesh | null = null;
  private shards!: ReturnType<typeof inst.batch>;
  private ring: ReturnType<typeof inst.add> | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lampMat = mats.unique({ color: 0x2a1a10, emissive: 0xffb45a, emissiveIntensity: 1, roughness: 0.5 });
  private sweepMat = mats.uniqueBasic({ color: 0x7fe8ff, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false });
  private blip: Blip = { x: CX, z: CZ, color: '#7fe8ff', size: 8 };

  constructor(private game: Game) {
    (game as any).sunsetSandGlassHunt = this;
    this.group.name = 'sunset-sand-glass-hunt';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.shards = inst.batch('orb', N_SHARDS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.3, 0.16, 0.3) });
    this.shards.visible = false;
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x7fe8ff, owner: this.group });
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(-157.8, 0.9, 452), 0, 0xff6a5a);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const p: THREE.BufferGeometry[] = [], a: THREE.BufferGeometry[] = [];
    // Coral hunt front: counter facing the road (-x), roof, posts.
    box(p, 0.5, 1.05, 11, -155.2, 0.52, CZ, CORAL);
    box(p, 0.7, 0.12, 11.4, -155.2, 1.12, CZ, WOOD);
    box(p, 0.5, 1.05, 11, -154.2, 0.52, CZ, DARK);
    box(p, 0.5, 0.35, 11.4, -154.2, 1.28, CZ, CORAL);
    box(p, 0.2, 3.1, 0.2, -155.2, 1.55, CZ - 5.2, WOOD);
    box(p, 0.2, 3.1, 0.2, -155.2, 1.55, CZ + 5.2, WOOD);
    box(p, 0.2, 3.1, 0.2, -154.2, 1.55, CZ - 5.2, WOOD);
    box(p, 0.2, 3.1, 0.2, -154.2, 1.55, CZ + 5.2, WOOD);
    box(p, 1.5, 0.14, 11.6, -154.7, 3.2, CZ, CORAL);
    // Sift rail: long low rail along the sand, coral posts + turquoise top.
    for (let i = 0; i < 6; i++) { const z = CZ - 11 + i * 4.4; cyl(p, 0.07, 1.0, -153.2, 0.5, z, CORAL, 8); }
    box(p, 0.16, 0.1, 24, -153.2, 1.02, CZ, TURQ);
    // Sand board: tilted board with a turquoise edge, set back from the rail.
    box(p, 0.12, 1.7, 2.2, -150.5, 0.85, CZ + 9.5, WOOD, 0, 0.28);
    box(p, 0.14, 0.12, 2.3, -150.5, 1.68, CZ + 9.5, TURQ);
    box(p, 0.14, 0.12, 0.5, -150.5, 0.55, CZ + 8.6, SAND, 0, 0.28);
    // Ground trim: sand strip + a few shells / stones in the hunt field.
    box(p, 20, 0.03, 28, CX, 0.015, CZ, SAND);
    cone(p, 0.22, 0.4, -158, 0.2, 449, TURQ);
    cone(p, 0.22, 0.4, -146, 0.2, 471, CORAL);
    cyl(p, 0.3, 0.35, -159, 0.18, 470, DARK, 8);
    cyl(p, 0.3, 0.35, -145, 0.18, 450, DARK, 8);
    this.front = merged(p, mats.std({ vertexColors: true, roughness: 0.85 }));
    if (this.front) this.group.add(this.front);
    // One pulsing accent mesh: lamp heads on the front + rail lamps.
    box(a, 0.5, 0.16, 0.3, -155.2, 2.95, CZ - 3.5, 0xffd27a);
    box(a, 0.5, 0.16, 0.3, -155.2, 2.95, CZ + 3.5, 0xffd27a);
    box(a, 0.24, 0.24, 0.24, -153.2, 1.22, CZ - 11, 0xffe9a0);
    box(a, 0.24, 0.24, 0.24, -153.2, 1.22, CZ + 11, 0xffe9a0);
    this.accent = merged(a, this.lampMat);
    if (this.accent) this.group.add(this.accent);
    // Glint sweep: flat band travelling the sand in z.
    this.sweep = new THREE.Mesh(new THREE.PlaneGeometry(20, 3.4).rotateX(-Math.PI / 2), this.sweepMat);
    this.sweep.position.set(-151.5, 0.06, this.sweepZ);
    this.sweep.renderOrder = 2;
    this.sweep.castShadow = false;
    this.sweep.visible = false;
    this.group.add(this.sweep);
    // PropKit dressing (6 max): neon, lamp, floodlight, stall, desk, cones.
    props.add(this.group, 'neon', { x: -155.4, y: 2.5, z: CZ, rotY: -Math.PI / 2, text: 'GLASS', color: 0x35d8ff });
    props.add(this.group, 'lamp', { x: -153, z: CZ - 7 });
    props.add(this.group, 'floodlight', { x: -153, z: CZ + 7, rotY: Math.PI / 2 });
    props.add(this.group, 'stall', { x: -149.5, z: CZ - 8.5, rotY: Math.PI / 2, text: 'GLASS', color: 0xff6a5a });
    props.add(this.group, 'desk', { x: -149.5, z: CZ + 8.5, rotY: Math.PI / 2, text: 'SIFT' });
    props.add(this.group, 'cones', { x: -153, z: CZ + 13, rotY: Math.PI / 2 });
  }

  busy() { return this.live; }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.tLeft = HUNT_T;
    this.found = 0;
    this.taken = new Array(N_SHARDS).fill(false);
    this.colored = new Array(N_SHARDS).fill(false);
    for (let i = 0; i < N_SHARDS; i++) {
      this.px[i] = -159 + ((i * 7.3) % 13) + Math.random() * 1.5;
      this.pz[i] = CZ - 11 + i * 2.1 + Math.random() * 0.8;
      _m.makeTranslation(this.px[i], 0.14, this.pz[i]);
      this.shards.setMatrixAt(i, _m);
      _c.setHex(SHARD_COLS[i % SHARD_COLS.length]);
      this.shards.setColorAt(i, _c);
      this.colored[i] = true;
    }
    this.shards.instanceMatrix.needsUpdate = true;
    this.shards.visible = true;
    this.sweep!.visible = true;
    this.ring?.setVisible(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-glass-glint', text: 'Sift the glass the glint touches' });
    this.game.hud.toast('THE GLINT IS MOVING', 'Sift only shards on the light');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/splash_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.end(false); }

  private isLowSun() {
    const h = this.game.gfx.timeOfDay;
    return h >= 16.2 || h < 7.8;
  }

  private glintOn(i: number) {
    const band = this.isLowSun() ? 2.2 : 1.0;
    return Math.abs(this.pz[i] - this.sweepZ) < band;
  }

  private end(won: boolean) {
    if (!this.live) return;
    this.live = false;
    this.shards.visible = false;
    if (this.sweep) this.sweep.visible = false;
    this.ring?.setVisible(true);
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'low-sun glass hunt' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-glass-glint' });
      this.game.hud.toast('GLINT HAUL', `+${PAY.job} dollars`);
    } else if (this.found >= 3) {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'partial glass hunt' });
      this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-glass-glint' });
      this.game.hud.toast('PARTIAL HAUL', `+${PAY.petty} dollars - ${this.found}/${NEED} glints`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-glass-glint' });
      this.game.hud.toast('SUN WENT DOWN', `${this.found}/${NEED} glints - try the next drop`);
    }
  }

  private sift(i: number) {
    if (!this.live || this.taken[i]) return;
    if (!this.glintOn(i)) {
      this.tLeft -= 10;
      this.game.hud.toast('DARK SIFT', 'No glint - minus 10 seconds');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(this.px[i], 1, this.pz[i]) });
      return;
    }
    this.taken[i] = true;
    this.shards.handles[i]?.setVisible(false);
    this.found++;
    if (!this.isLowSun()) {
      this.game.wanted.addHeat(15);
      this.game.hud.toast('DAYLIGHT GLINT', '+15 heat - pocketed in daylight');
    } else {
      this.game.hud.toast('GLINT POCKETED', `${this.found}/${NEED} glints`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(this.px[i], 1, this.pz[i]) });
    if (this.found >= NEED) this.end(true);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) > NEAR * NEAR) { this.group.visible = false; return; }
    if (!this.group.visible) this.group.visible = true;
    const d = Math.min(dt, 0.05);
    // Front lamp pulses on the one unique emissive material.
    const glow = 0.7 + Math.sin(this.game.time * 3.2) * 0.55;
    if (Math.abs(glow - this.lastGlow) > 0.01) { this.lampMat.emissiveIntensity = glow; this.lastGlow = glow; }
    const p = this.game.player.position;
    const nearPlayer = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100;
    if (!this.live) {
      if (nearPlayer && !this.ring?.visible) this.ring?.setVisible(true);
      if (nearPlayer) {
        (this.game as any).interact?.offer({
          id: 'sunset-glass-hunt', x: CX, y: 1, z: CZ, r: 5, priority: 5,
          label: this.isLowSun() ? 'Start the low-sun glass hunt' : 'Start the glass hunt - 150 seconds',
          act: () => this.start(),
        });
      }
      return;
    }
    this.tLeft -= d;
    if (this.tLeft <= 0) { this.end(false); return; }
    // The glint sweep travels the sand; low sun widens the bright band.
    this.sweepZ += this.sweepDir * d * 4.2;
    if (this.sweepZ > CZ + 12) { this.sweepZ = CZ + 12; this.sweepDir = -1; }
    if (this.sweepZ < CZ - 12) { this.sweepZ = CZ - 12; this.sweepDir = 1; }
    if (Math.abs(this.sweepZ - this.lastSweepZ) > 0.02 && this.sweep) {
      this.sweep.position.z = this.sweepZ;
      this.lastSweepZ = this.sweepZ;
      const op = this.isLowSun() ? 0.5 : 0.28;
      if (Math.abs(this.sweepMat.opacity - op) > 0.01) this.sweepMat.opacity = op;
    }
    this.setHud(`GLASS ${this.found}/${NEED} - ${Math.ceil(this.tLeft)}s - ${this.isLowSun() ? 'LOW SUN' : 'DAYLIGHT +HEAT'}`);
    this.game.frameBlips.push(this.blip);
    // Sift offer: nearest untaken shard within reach.
    if (!this.game.player.vehicle && !this.game.dead) {
      let best = -1, bestD = 12.25;
      for (let i = 0; i < N_SHARDS; i++) {
        if (this.taken[i]) continue;
        const dd = (p.x - this.px[i]) ** 2 + (p.z - this.pz[i]) ** 2;
        if (dd < bestD) { bestD = dd; best = i; }
      }
      if (best >= 0) {
        const on = this.glintOn(best);
        (this.game as any).interact?.offer({
          id: 'sunset-glass-sift', x: this.px[best], y: 1, z: this.pz[best], r: 3.5, priority: 6,
          label: on ? `Sift glowing glass ${this.found}/${NEED}` : `Sift dark sand - costs 10 seconds`,
          act: () => this.sift(best),
        });
      }
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, found: this.found, remaining: Math.max(0, this.tLeft), sweepZ: this.sweepZ, hour: this.game.gfx.timeOfDay, lowSun: this.isLowSun() };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.front?.geometry.dispose();
    this.accent?.geometry.dispose();
    this.sweep?.geometry.dispose();
    this.lampMat.dispose();
    this.sweepMat.dispose();
    this.shards.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).sunsetSandGlassHunt;
  }
}
