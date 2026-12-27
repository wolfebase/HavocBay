import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 518, CZ = -22;
const ROOF_Y = 7;
const TILE_N = 13;
const TILE_Z0 = -29.2, TILE_STEP = 1.2;
const GANTRY_X = 503.5;
const DURATION = 120, GAP_WINDOW = 4, STALL_LOSS = 10, STALL_PAUSE = 1.5;
const MID_TILES = 6;
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _v = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1);

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry { return g.index ? g.toNonIndexed() : g; }
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); p.push(tint(flat(g), hex));
}

export class RooftopDominoCascade implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private tiles: THREE.InstancedMesh | null = null;
  private tileMat = mats.unique({ color: 0x2ec4b6, emissive: 0xff6a3d, emissiveIntensity: 0.35, roughness: 0.45 });
  private angles = new Float32Array(TILE_N);
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: GANTRY_X, z: CZ, color: '#ffd23f', size: 8 };
  private disposed = false;
  private active = false;
  private phase: 'tipping' | 'gap' | 'stall' = 'tipping';
  private idx = 0; private fallen = 0; private keeps = 0; private midPaid = false;
  private phaseT = 0; private timeLeft = DURATION;
  private car: Vehicle | null = null;
  private ped: CharacterModel | null = null;
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).rooftopDominoCascade = this;
    this.group.name = 'rooftop-domino-cascade';
    game.gfx.scene.add(this.group);
    this.buildFront();
    this.buildTiles();
    props.add(this.group, 'neon', { x: 505.7, y: 4.6, z: CZ, rotY: -Math.PI / 2, text: 'DOMINO', color: 0xff6a3d });
    props.add(this.group, 'lamp', { x: 504, z: -27.6 });
    props.add(this.group, 'desk', { x: 504.6, z: -18.6, rotY: -0.4, text: 'KEEP', color: 0x2ec4b6 });
    props.add(this.group, 'stall', { x: 500.8, z: -27.6, rotY: Math.PI / 2, text: 'TILES', color: 0xff7a5c });
    props.add(this.group, 'floodlight', { x: 504, z: -16.4 });
    props.add(this.group, 'cones', { x: 501, z: CZ, rotY: Math.PI / 2, color: 0xff7a5c });
    this.ring = inst.add('ring', { x: GANTRY_X, y: 0.06, z: CZ, scale: 2.6, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.spawnCar();
    this.spawnPusher();
    this.resetTiles(true);
  }

  private buildFront() {
    const p: THREE.BufferGeometry[] = [];
    const stucco = 0xead9b8, coral = 0xff7a5c, teal = 0x2ec4b6, dark = 0x2b2f36;
    // sand apron + stucco block (west face toward the street, x 506..530, z -30..-14)
    part(p, new THREE.BoxGeometry(28, 0.12, 20), 0xd8c49a, CX, 0.06, CZ);
    part(p, new THREE.BoxGeometry(24, ROOF_Y, 16), stucco, CX, ROOF_Y / 2, CZ);
    part(p, new THREE.BoxGeometry(24.6, 0.5, 16.6), teal, CX, ROOF_Y + 0.25, CZ);
    // coral parapet along the west roof line + south return
    part(p, new THREE.BoxGeometry(1.3, 0.95, 16.4), coral, 506.6, ROOF_Y + 0.48, CZ);
    part(p, new THREE.BoxGeometry(24.2, 0.8, 1.1), coral, CX, ROOF_Y + 0.4, -14.6);
    part(p, new THREE.BoxGeometry(24.2, 0.8, 1.1), coral, CX, ROOF_Y + 0.4, -29.4);
    part(p, new THREE.BoxGeometry(1.5, 0.18, 16.6), 0xffd23f, 506.5, ROOF_Y + 0.97, CZ);
    // roof furniture: vents, hatch, AC boxes
    part(p, new THREE.BoxGeometry(2.2, 1.1, 2.2), 0x8a97a3, 516, ROOF_Y + 0.55, -27);
    part(p, new THREE.BoxGeometry(1.8, 0.9, 1.8), 0x6a7078, 522, ROOF_Y + 0.45, -17.5);
    part(p, new THREE.BoxGeometry(2.6, 0.7, 1.4), dark, 521, ROOF_Y + 0.35, -25.5);
    // windows down the west front, door and trim
    for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++)
      part(p, new THREE.BoxGeometry(0.15, 1.5, 1.7), dark, 505.9, 2.2 + j * 3.1, -27.5 + i * 3.6);
    part(p, new THREE.BoxGeometry(0.2, 2.3, 1.3), teal, 505.9, 1.15, -22.6);
    part(p, new THREE.BoxGeometry(0.25, 0.35, 16.2), coral, 505.9, 5.6, CZ);
    part(p, new THREE.BoxGeometry(0.25, 0.35, 16.2), coral, 505.9, 1.7, CZ);
    const geo = mergeGeometries(p, false); p.forEach((g) => g.dispose()); if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // brass start gantry (custom, one merged mesh)
    const b: THREE.BufferGeometry[] = [];
    part(b, new THREE.BoxGeometry(0.3, 4.4, 0.3), 0xd8a63a, GANTRY_X, 2.2, -26.4);
    part(b, new THREE.BoxGeometry(0.3, 4.4, 0.3), 0xd8a63a, GANTRY_X, 2.2, -17.6);
    part(b, new THREE.BoxGeometry(0.35, 0.35, 9.6), 0xd8a63a, GANTRY_X, 4.4, CZ);
    part(b, new THREE.BoxGeometry(0.22, 0.22, 9.6), 0xd8a63a, GANTRY_X, 3.5, CZ);
    part(b, new THREE.BoxGeometry(0.22, 1.15, 0.22), 0xd8a63a, GANTRY_X, 3.9, -22, 0.6, 0, 0);
    part(b, new THREE.BoxGeometry(0.7, 0.7, 0.7), 0xff6a3d, GANTRY_X, 4.85, CZ);
    const bg = mergeGeometries(b, false); b.forEach((g) => g.dispose()); if (!bg) return;
    this.myGeos.push(bg);
    const gantry = new THREE.Mesh(bg, mats.std({ color: 0xd8a63a, roughness: 0.3, metalness: 1 }));
    gantry.castShadow = false; gantry.matrixAutoUpdate = false; gantry.updateMatrix();
    this.group.add(gantry);
  }

  private buildTiles() {
    const geo = new THREE.BoxGeometry(0.55, 1.5, 0.55);
    this.myGeos.push(geo);
    const mesh = new THREE.InstancedMesh(geo, this.tileMat, TILE_N);
    mesh.castShadow = false; mesh.frustumCulled = false; mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.tiles = mesh; this.group.add(mesh);
  }

  private syncTiles() {
    if (!this.tiles) return;
    for (let i = 0; i < TILE_N; i++) {
      const a = this.angles[i];
      const hidden = !this.active && i > 0;
      _e.set(0, 0, a); _q.setFromEuler(_e);
      _v.set(508 - Math.sin(a) * 0.75, ROOF_Y + 0.5 + Math.cos(a) * 0.75, TILE_Z0 - i * TILE_STEP);
      _s.setScalar(hidden ? 0.0001 : 1);
      _m.compose(_v, _q, _s);
      this.tiles.setMatrixAt(i, _m);
    }
    this.tiles.instanceMatrix.needsUpdate = true;
  }

  private resetTiles(atRest: boolean) {
    this.angles.fill(0);
    if (atRest) this.active = false;
    this.syncTiles();
  }

  private spawnCar() {
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(498.5, 0.9, CZ), Math.PI / 2, 0x2ec4b6);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private spawnPusher() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.31));
      m.object.position.set(504.9, 0, -19.6); m.object.rotation.y = Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.active || this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'Domino cascade entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.active = true; this.idx = 0; this.fallen = 0; this.keeps = 0; this.midPaid = false;
    this.timeLeft = DURATION; this.phase = 'tipping'; this.phaseT = 0;
    this.resetTiles(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'rooftop-domino-cascade', text: 'Keep the roof-line fall alive' });
    this.game.bus.emit('toast', { big: 'CASCADE STARTED', small: `Keep the fall alive - ${DURATION} seconds` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
  }

  private keepFall() {
    if (!this.active || this.phase !== 'gap') return;
    this.keeps++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'Domino fall keep' });
    this.game.hud.toast('FALL KEPT!', `+${PAY.petty} dollars - next tile goes`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/switch_001.ogg', { volume: 0.5 });
    this.advance();
  }

  private advance() {
    this.idx++;
    if (this.idx >= TILE_N) { this.finish(); return; }
    this.phase = 'tipping'; this.phaseT = 0;
  }

  private stall() {
    this.timeLeft = Math.max(0, this.timeLeft - STALL_LOSS);
    this.phase = 'stall'; this.phaseT = 0;
    this.game.hud.toast('FALL STALLED!', `${STALL_LOSS} seconds lost - keep it alive next time`);
    this.game.shake += 0.03;
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_001.ogg', { volume: 0.5 });
  }

  private finish() {
    this.active = false; this.setHud('');
    if (this.keeps >= 2) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'Domino cascade banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'rooftop-domino-cascade' });
      this.game.bus.emit('toast', { big: 'CASCADE BANKED!', small: `All ${TILE_N} tiles - +${PAY.job} dollars` });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'rooftop-domino-cascade' });
      this.game.bus.emit('toast', { big: 'FALL DIED', small: 'Keep the fall alive twice to bank it' });
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    this.resetTiles(true);
  }

  private failOut() {
    this.active = false; this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'rooftop-domino-cascade' });
    this.game.bus.emit('toast', { big: 'OUT OF TIME', small: `Fell ${this.fallen} of ${TILE_N} tiles` });
    this.resetTiles(true);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > 300) {
      if (!this.active) { this.group.visible = false; this.setHud(''); return; }
      // active far away: clock still runs, no offers / ped work
      this.timeLeft -= dt; if (this.timeLeft <= 0) { this.failOut(); return; }
    } else {
      this.group.visible = true;
    }
    if (this.active && Math.hypot(cam.x - CX, cam.z - CZ) <= 300) {
      this.timeLeft -= dt;
      if (this.game.dead || this.timeLeft <= 0) { this.failOut(); return; }
      this.phaseT += dt;
      if (this.phase === 'tipping') {
        const prev = this.angles[this.idx];
        this.angles[this.idx] = Math.min(1.45, this.angles[this.idx] + dt * 2.4);
        if (this.angles[this.idx] !== prev) this.syncTiles();
        if (this.angles[this.idx] >= 1.45) {
          this.fallen++;
          if (this.fallen === MID_TILES + 1 && !this.midPaid) {
            this.midPaid = true;
            if (this.keeps >= 1) {
              this.game.bus.emit('cash', { amount: PAY.job, reason: 'Domino fall past 6 tiles' });
              this.game.bus.emit('toast', { big: 'PAST 6 TILES!', small: `+${PAY.job} dollars` });
            } else this.game.hud.toast('PAST 6 TILES', 'Keep the fall alive to bank it');
          }
          this.phase = 'gap'; this.phaseT = 0;
          (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.4 });
        }
      } else if (this.phase === 'gap') {
        if (this.phaseT >= GAP_WINDOW) this.stall();
      } else if (this.phase === 'stall' && this.phaseT >= STALL_PAUSE) {
        this.advance();
      }
      this.setHud(`DOMINO ${this.fallen}/${TILE_N} · ${Math.max(0, Math.ceil(this.timeLeft))}s · keeps ${this.keeps}`);
      this.game.frameBlips.push(this.blip);
      const p = this.game.player;
      if (!p.vehicle && !this.game.dead && this.phase === 'gap' && Math.hypot(p.position.x - GANTRY_X, p.position.z - CZ) < 4.5) {
        (this.game as any).interact?.offer({
          id: 'rooftop-domino-keep', x: GANTRY_X, y: 1, z: CZ, r: 4.5, priority: 5, hold: 1,
          label: `Keep the fall alive - +${PAY.petty} dollars`,
          act: () => this.keepFall(),
        });
      }
      if (Math.hypot(cam.x - CX, cam.z - CZ) < 120) this.ped?.update(dt);
      return;
    }
    this.ring.setVisible(true);
    if (Math.hypot(cam.x - CX, cam.z - CZ) < 300) {
      const p = this.game.player;
      if (!p.vehicle && !this.game.dead && Math.hypot(p.position.x - GANTRY_X, p.position.z - CZ) < 4.5) {
        (this.game as any).interact?.offer({
          id: 'rooftop-domino-start', x: GANTRY_X, y: 1, z: CZ, r: 4.5, priority: 4,
          label: `Start domino cascade - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
        this.setHud(`PALM FLATS DOMINO · ${TILE_N} tiles, ${DURATION}s`);
      } else {
        this.setHud('');
        if (Math.hypot(cam.x - CX, cam.z - CZ) < 260) this.game.frameBlips.push(this.blip);
      }
      if (Math.hypot(cam.x - CX, cam.z - CZ) < 120) this.ped?.update(dt);
    }
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.hud?.remove();
    this.ring.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    for (const g of this.myGeos) g.dispose();
    this.tileMat.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).rooftopDominoCascade;
  }
}
