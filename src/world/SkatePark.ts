/**
 * S3399 - Crown Heights Skate Park, rebuilt around the bowl.
 * One stone-edged bowl with a gold rim, a chalk arrow that sweeps the rim
 * every 4 s, one parked car at the kerb. The Arrow Drop: pay PAY.petty at
 * the board rack, then drop 6 times only where the arrow points. A wrong
 * bowl costs 10 s; 6 clean drops pay PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = -41, CZ = 41;
const BOWL = { x: -41, z: 27 };
const RIM = 7;
const RACK = { x: -41, z: 18.5 };
const SESSION = 120, NEED = 6, CYCLE = 4, SWEEP = 0.6;
const NEAR = 300;

const PADS: { name: string; x: number; z: number }[] = [
  { name: 'NORTH-WEST', x: BOWL.x - 6.7, z: BOWL.z - 6.7 },
  { name: 'NORTH-EAST', x: BOWL.x + 6.7, z: BOWL.z - 6.7 },
  { name: 'SOUTH-EAST', x: BOWL.x + 6.7, z: BOWL.z + 6.7 },
  { name: 'SOUTH-WEST', x: BOWL.x - 6.7, z: BOWL.z + 6.7 },
];
const GOLD = 0xffd23f, GREEN = 0x2fa84f, STONE = 0x9a9484, DARKSTONE = 0x6a665c;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
const yawOf = (x: number, z: number) => Math.atan2(x, z);
const angDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

export class SkatePark implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  // Materials in this file: exactly two. standMat (vertex colours) covers every
  // standing part; glow covers the moving chalk arrow. Nothing else here.
  private standMat = mats.std({ vertexColors: true, roughness: 0.92, metalness: 0.02, side: THREE.DoubleSide });
  private glow = mats.unique({ color: 0x222200, emissive: GOLD, emissiveIntensity: 1 });
  private arrow = new THREE.Group();
  private skaters: THREE.InstancedMesh | null = null;
  private skatePhase = 0;
  private lastArrowX = NaN; private lastArrowZ = NaN; private lastArrowYaw = NaN; private lastGlow = NaN;
  private _m = new THREE.Matrix4(); private _q = new THREE.Quaternion(); private _p = new THREE.Vector3(); private _s = new THREE.Vector3(1, 1, 1); private _up = new THREE.Vector3(0, 1, 0);
  private ring: InstHandle;
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 1.6 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private drops = 0;
  private sessionT = 0;
  private cooldown = 0;
  private target = 0;
  private cycleT = 0;
  private yaw = yawOf(PADS[0].x - BOWL.x, PADS[0].z - BOWL.z);
  private fromYaw = this.yaw;
  private sweepT = 0;
  private ringTarget = -1;

  constructor(private game: Game) {
    (game as any).skatePark = this;
    this.group.name = 'skate-park';
    game.gfx.scene.add(this.group);
    this.runGroup.name = 'skate-park-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: GOLD, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.end(false, 'Wiped out'); });
  }

  private build() {
    // At rest: only the SKATE sign and the 2.5 m ring at (CX, CZ). Everything
    // below (bowl, rack, arrow, dressing) lives in runGroup, shown only while
    // an Arrow Drop run is live and hidden again when it ends.
    props.add(this.group, 'sign', { x: CX, z: CZ, text: 'SKATE', color: GOLD });
    const parts: THREE.BufferGeometry[] = [];
    const bx = BOWL.x, bz = BOWL.z;
    // deck slab and border curbs
    parts.push(part(new THREE.BoxGeometry(24, 0.35, 18), bx, 0.16, bz + 1, 0, 0, 0, 0x8d8d92));
    parts.push(part(new THREE.BoxGeometry(24, 0.1, 18), bx, 0.37, bz + 1, 0, 0, 0, 0xa8a8ad));
    // bowl interior: shallow lathe, green concrete
    const prof = [new THREE.Vector2(0.4, 0.05), new THREE.Vector2(2, 0.12), new THREE.Vector2(4, 0.35),
      new THREE.Vector2(5.5, 0.65), new THREE.Vector2(6.5, 0.95), new THREE.Vector2(RIM, 1.2)];
    parts.push(part(new THREE.LatheGeometry(prof, 28), bx, 0.4, bz, 0, 0, 0, 0x7fa98a));
    // stone outer wall and coping stones
    parts.push(part(new THREE.CylinderGeometry(RIM + 0.6, RIM + 0.6, 1.35, 28, 1, true), bx, 1.05, bz, 0, 0, 0, DARKSTONE));
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      parts.push(part(new THREE.BoxGeometry(1.15, 0.28, 0.5), bx + Math.cos(a) * (RIM + 0.15), 1.42, bz + Math.sin(a) * (RIM + 0.15), 0, -a, 0, STONE));
    }
    // board rack: posts, bar and three leaning boards
    parts.push(part(new THREE.BoxGeometry(0.14, 1.3, 0.14), RACK.x - 0.9, 0.65, RACK.z, 0, 0, 0, 0x333845));
    parts.push(part(new THREE.BoxGeometry(0.14, 1.3, 0.14), RACK.x + 0.9, 0.65, RACK.z, 0, 0, 0, 0x333845));
    parts.push(part(new THREE.BoxGeometry(2, 0.12, 0.12), RACK.x, 1.28, RACK.z, 0, 0, 0, 0x333845));
    for (let i = -1; i <= 1; i++) parts.push(part(new THREE.BoxGeometry(0.28, 0.06, 1.1), RACK.x + i * 0.7, 0.55, RACK.z - 0.3, -0.5, 0, 0, i === 0 ? GREEN : 0xe23b2e));
    // rim lamp pole and head, gold rim line: all into the one standing mesh
    parts.push(part(new THREE.CylinderGeometry(0.08, 0.11, 3.2, 8), bx + RIM + 0.4, 1.6, bz, 0, 0, 0, 0x3a3f4a));
    parts.push(part(new THREE.BoxGeometry(0.75, 0.28, 0.75), bx + RIM + 0.4, 3.35, bz, 0, 0, 0, GOLD));
    parts.push(part(new THREE.TorusGeometry(RIM + 0.15, 0.07, 8, 44), bx, 1.55, bz, Math.PI / 2, 0, 0, GOLD));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, this.standMat);
      mesh.name = 'skate-park-bowl';
      mesh.receiveShadow = true;
      this.runGroup.add(mesh);
    }
    // chalk arrow: shaft + head merged into one mesh on the glow material
    const arrowParts: THREE.BufferGeometry[] = [
      part(new THREE.BoxGeometry(0.36, 0.12, 2.2), 0, 0, 0.4, 0, 0, 0),
      part(new THREE.ConeGeometry(0.55, 1.2, 4), 0, 0, -1.1, -Math.PI / 2, 0, 0),
    ];
    const arrowGeo = mergeGeometries(arrowParts, false);
    arrowParts.forEach((g) => g.dispose());
    if (arrowGeo) {
      const arrowMesh = new THREE.Mesh(arrowGeo, this.glow);
      arrowMesh.name = 'skate-park-chalk-arrow';
      this.arrow.add(arrowMesh);
    }
    this.arrow.name = 'skate-park-chalk-arrow';
    this.runGroup.add(this.arrow);
    this.buildSkaters();
    // PropKit dressing (5 props)
    props.add(this.runGroup, 'neon', { x: RACK.x, y: 3.2, z: RACK.z - 0.8, text: 'SKATE BOWL', color: GOLD });
    props.add(this.runGroup, 'stall', { x: bx - 11, z: bz - 8, rotY: Math.PI / 2, text: 'BOARDS', color: GREEN });
    props.add(this.runGroup, 'crates', { x: bx + 11.5, z: bz - 7, rotY: -0.3, color: GREEN });
    props.add(this.runGroup, 'cones', { x: bx - 11, z: bz + 8.5, rotY: Math.PI / 2 });
    props.add(this.runGroup, 'floodlight', { x: bx + 11, z: bz + 8, rotY: -Math.PI / 2 });
  }

  private buildSkaters() {
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.BoxGeometry(0.55, 0.07, 1.3), 0, 0.09, 0, 0, 0, 0, GOLD),
      part(new THREE.BoxGeometry(0.18, 0.55, 0.18), -0.13, 0.42, 0.12, 0, 0, 0, 0x2b2f38),
      part(new THREE.BoxGeometry(0.18, 0.55, 0.18), 0.13, 0.42, -0.12, 0, 0, 0, 0x2b2f38),
      part(new THREE.BoxGeometry(0.45, 0.6, 0.25), 0, 0.95, 0, 0, 0, 0, 0x3a6ea5),
      part(new THREE.SphereGeometry(0.16, 8, 6), 0, 1.45, 0, 0, 0, 0, 0xd9a075),
      part(new THREE.BoxGeometry(0.14, 0.5, 0.14), -0.32, 0.95, 0, 0, 0, 0.4, 0x3a6ea5),
      part(new THREE.BoxGeometry(0.14, 0.5, 0.14), 0.32, 0.95, 0, 0, 0, -0.4, 0x3a6ea5),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.InstancedMesh(geo, this.standMat, 5);
    mesh.name = 'skate-park-skaters';
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const tints = [0xffffff, 0xffb3a3, 0xa3d8ff, 0xffe9a3, 0xc3a3ff];
    for (let i = 0; i < 5; i++) mesh.setColorAt(i, new THREE.Color(tints[i]));
    this.group.add(mesh);
    this.skaters = mesh;
    for (let i = 0; i < 5; i++) this.placeSkater(i, (i / 5) * Math.PI * 2);
    mesh.instanceMatrix.needsUpdate = true;
  }

  private placeSkater(i: number, a: number) {
    if (!this.skaters) return;
    const x = BOWL.x + Math.cos(a) * 10.5, z = BOWL.z + 1 + Math.sin(a) * 7.2;
    this._q.setFromAxisAngle(this._up, Math.atan2(-Math.sin(a) * 10.5, Math.cos(a) * 7.2));
    this._m.compose(this._p.set(x, 0, z), this._q, this._s);
    this.skaters.setMatrixAt(i, this._m);
  }

  private start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'skate park board')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.running = true; this.drops = 0; this.sessionT = 0; this.cooldown = 0; this.cycleT = 0;
    this.runGroup.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'arrow-drop', text: 'Drop where the arrow points' });
    this.game.hud.toast('ARROW DROP', `Drop ${NEED} times where the arrow points - wrong bowl costs 10 seconds`);
  }

  private end(won: boolean, reason: string) {
    if (!this.running) return;
    this.running = false;
    this.game.bus.emit('mission', { kind: won ? 'pass' : 'fail', id: 'arrow-drop' });
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'Arrow Drop' });
      this.game.hud.toast('ALL SIX CLEAN', `+${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(BOWL.x, 1, BOWL.z) });
    } else {
      this.game.hud.toast('ARROW DROP OVER', reason);
    }
    this.ringTarget = -1;
    this.runGroup.visible = false;
    this.ring.set(CX, 0.06, CZ, 2.5);
  }

  private drop(i: number) {
    if (!this.running || this.cooldown > 0 || this.disposed) return;
    this.cooldown = 1.2;
    if (i === this.target) {
      this.drops++;
      this.game.hud.toast(`CLEAN DROP ${this.drops}/${NEED}`, PADS[i].name);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(PADS[i].x, 1, PADS[i].z) });
      if (this.drops >= NEED) this.end(true, 'All six clean');
    } else {
      this.sessionT += 10;
      this.game.hud.toast('WRONG BOWL', `Minus 10 seconds - follow the arrow`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(PADS[i].x, 1, PADS[i].z) });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.running; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) > NEAR * NEAR) { if (this.group.visible) this.group.visible = false; this.setHud(''); return; }
    if (dt <= 0 || this.disposed) return;
    const g = this.game, p = g.player.position;
    if (!this.group.visible) this.group.visible = true;
    this.skatePhase += dt * 0.35;
    if (this.skaters) {
      for (let i = 0; i < 5; i++) this.placeSkater(i, this.skatePhase + (i / 5) * Math.PI * 2);
      this.skaters.instanceMatrix.needsUpdate = true;
    }
    // Arrow only matters while a run is live (its group is hidden at rest).
    if (this.running) {
      this.cycleT += dt;
      if (this.cycleT >= CYCLE) {
        this.cycleT -= CYCLE;
        this.target = (this.target + 1) % PADS.length;
        this.fromYaw = this.yaw;
        this.sweepT = SWEEP;
      }
      if (this.sweepT > 0) {
        this.sweepT -= dt;
        const t = Math.max(0, 1 - this.sweepT / SWEEP);
        this.yaw = this.fromYaw + angDiff(yawOf(PADS[this.target].x - BOWL.x, PADS[this.target].z - BOWL.z), this.fromYaw) * t;
      }
      const ax = BOWL.x + Math.sin(this.yaw) * (RIM + 0.15), az = BOWL.z + Math.cos(this.yaw) * (RIM + 0.15);
      if (Math.abs(ax - this.lastArrowX) > 1e-4 || Math.abs(az - this.lastArrowZ) > 1e-4 || Math.abs(this.yaw - this.lastArrowYaw) > 1e-4) {
        this.lastArrowX = ax; this.lastArrowZ = az; this.lastArrowYaw = this.yaw;
        this.arrow.position.set(ax, 1.62, az);
        this.arrow.rotation.y = this.yaw;
      }
      const glow = 0.9 + Math.sin(g.time * 3) * 0.4;
      if (Math.abs(glow - this.lastGlow) > 0.02) { this.lastGlow = glow; this.glow.emissiveIntensity = glow; }
    }
    g.frameBlips.push(this.blip);
    const pad = PADS[this.target];
    if (this.running) {
      this.sessionT += dt;
      this.cooldown = Math.max(0, this.cooldown - dt);
      if (this.ringTarget !== this.target) {
        this.ringTarget = this.target;
        this.ring.set(pad.x, 0.06, pad.z, 2.5);
      }
      this.setHud(`DROPS ${this.drops}/${NEED} - ${Math.max(0, Math.ceil(SESSION - this.sessionT))}s - ${pad.name}`);
      if (this.sessionT >= SESSION) { this.end(false, 'Time is up'); return; }
      if (Math.hypot(p.x - BOWL.x, p.z - BOWL.z) > 45) { this.end(false, 'You left the bowl'); return; }
      if (!g.player.vehicle && !g.dead) {
        for (let i = 0; i < PADS.length; i++) {
          if ((p.x - PADS[i].x) ** 2 + (p.z - PADS[i].z) ** 2 < 16) {
            (g as any).interact?.offer({
              id: `arrow-drop-${i}`, x: PADS[i].x, y: 1, z: PADS[i].z, r: 4, priority: 3,
              label: `Drop here - ${PADS[i].name}`,
              act: () => this.drop(i),
            });
          }
        }
      }
    } else {
      this.setHud('');
      if (!g.player.vehicle && !g.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (g as any).interact?.offer({
          id: 'arrow-drop-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Arrow Drop - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      }
    }
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.runGroup.visible = false;
    this.ring.remove();
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.glow.dispose();
    delete (this.game as any).skatePark;
  }
}
