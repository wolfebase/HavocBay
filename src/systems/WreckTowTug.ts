/**
 * Wreck Tow Tug - the slide is the tow. A tow only holds while the wreck
 * slides, so pull on the slide and ease off on the stop. One offer starts
 * a 150-second tow for PAY.petty: 6 clean pulls on the slide bank PAY.job,
 * a pull on a stopped wreck costs 10 seconds. Tow truck at PARK (151.5, 200)
 * on the pavement west of street x = 164, ground y 0. Show spot:
 * 137,2,200 looking at 152,2,200.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const PARK_X = 151.5, PARK_Z = 200; // verified: pavement, 12.5 m west of x=164
const TRUCK_X = 149.2, TRUCK_Z = 200;
const RAIL_X = 152.6;                 // wreck slide line, on the pavement
const SLIDE_A = 195, SLIDE_B = 205;  // slide ends (10 m of slide)
const NEAR = 300;
const RUN_T = 150;
const CYCLE = 10;                    // 6 s sliding, 4 s stopped
const SLIDE_T = 6;
const PULL_CD = 1.4;
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class WreckTowTug implements System {
  static anchor = { x: PARK_X, z: PARK_Z, r: 30 };
  private group = new THREE.Group();
  private blip: Blip = { x: PARK_X, z: PARK_Z, color: '#ff8a3c', size: 8 };
  private ring!: InstHandle;
  private lampMat = mats.unique({ color: 0x332a18, emissive: 0xffc27a, emissiveIntensity: 1 });
  private cable!: THREE.Mesh;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private wreck: Vehicle | null = null;
  private pulls = 0;
  private timeLeft = RUN_T;
  private slideT = 0;
  private slideZ = SLIDE_A;
  private slideDir = 1;
  private pullCd = 0;

  constructor(private game: Game) {
    (game as any).wreckTowTug = this;
    this.group.name = 'wreck-tow-tug';
    game.gfx.scene.add(this.group);
    this.buildTruck();
    this.buildRail();
    // 6 PropKit props: TOW neon, lamp, floodlight, sign, stall, crates
    props.add(this.group, 'neon', { x: 152.2, y: 4.4, z: PARK_Z - 6, rotY: Math.PI / 2, text: 'TOW', color: 0xffd98a });
    props.add(this.group, 'lamp', { x: 148.4, z: PARK_Z - 6.5 });
    props.add(this.group, 'floodlight', { x: 148.4, z: PARK_Z + 6.5, rotY: Math.PI / 2 });
    props.add(this.group, 'sign', { x: 152.2, z: PARK_Z + 6, rotY: Math.PI / 2, text: 'WRECK TOW', color: 0xff8a3c });
    props.add(this.group, 'stall', { x: 147.2, z: PARK_Z - 6.5, rotY: Math.PI / 2, text: 'TOW YARD', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: 147.2, z: PARK_Z + 6.5, rotY: 0.3, color: 0x8a6a40 });
    this.ring = inst.add('ring', { x: PARK_X, y: 0.05, z: PARK_Z, scale: 3, color: 0xff8a3c, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'Tow lost'); });
  }

  private buildTruck() {
    const p: THREE.BufferGeometry[] = [];
    // dark-orange tow truck, length along z, cab south, flatbed north
    p.push(part(2.4, 0.9, 6.2, TRUCK_X, 0.75, TRUCK_Z, 0xb3541a));
    p.push(part(2.2, 0.5, 6.4, TRUCK_X, 0.3, TRUCK_Z, 0x241a12));
    p.push(part(2.2, 1.05, 1.7, TRUCK_X, 1.7, TRUCK_Z + 2.6, 0xd9732a)); // cab
    p.push(part(2.0, 0.55, 0.15, TRUCK_X, 1.85, TRUCK_Z + 3.42, 0x2b3a4a)); // windscreen
    p.push(part(2.3, 0.25, 2.6, TRUCK_X, 1.32, TRUCK_Z - 1.5, 0x8a8f96)); // flatbed deck
    // grey boom: raised frame + winch drum + tip over the rail
    p.push(part(0.28, 0.28, 3.6, TRUCK_X, 2.35, TRUCK_Z - 1.2, 0x9aa0a8, 0, 0, 0.5));
    p.push(part(0.28, 0.28, 3.6, TRUCK_X + 1.0, 2.35, TRUCK_Z - 1.2, 0x9aa0a8, 0, 0, 0.5));
    p.push(part(0.7, 0.5, 0.7, TRUCK_X, 1.55, TRUCK_Z - 0.4, 0x6b7078));
    p.push(part(0.5, 0.5, 0.5, TRUCK_X + 1.4, 2.6, TRUCK_Z - 2.6, 0x9aa0a8));
    // warm-white TOW sign board on the cab roof
    p.push(part(1.9, 0.7, 0.15, TRUCK_X, 2.75, TRUCK_Z + 2.6, 0xfff2cc));
    p.push(part(1.9, 0.12, 0.2, TRUCK_X, 2.35, TRUCK_Z + 2.6, 0x3a3d4a));
    // cyan + pink Neon Strip trim, wheels
    p.push(part(2.45, 0.14, 0.14, TRUCK_X, 1.05, TRUCK_Z - 2.9, 0x35e0ff));
    p.push(part(2.45, 0.14, 0.14, TRUCK_X, 1.05, TRUCK_Z + 2.9, 0xff4fa3));
    for (const [wx, wz] of [[-1.05, 2.2], [1.05, 2.2], [-1.05, -2.2], [1.05, -2.2]] as const)
      p.push(part(0.45, 0.85, 0.85, TRUCK_X + wx, 0.45, TRUCK_Z + wz, 0x141414));
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.4 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const lampGeo = new THREE.BoxGeometry(0.3, 0.3, 0.9);
    this.geos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(TRUCK_X + 1.35, 2.6, TRUCK_Z - 2.6);
    lamp.matrixAutoUpdate = false; lamp.updateMatrix();
    this.group.add(lamp);
  }

  private buildRail() {
    const p: THREE.BufferGeometry[] = [];
    // wreck rail: posts + top and ground rails along the slide line
    for (let i = 0; i < 6; i++) p.push(part(0.14, 1.0, 0.14, RAIL_X, 0.5, SLIDE_A + i * 2, 0x39424a));
    p.push(part(0.14, 0.14, SLIDE_B - SLIDE_A + 0.3, RAIL_X, 1.05, (SLIDE_A + SLIDE_B) / 2, 0xff8a3c));
    p.push(part(0.2, 0.16, SLIDE_B - SLIDE_A + 0.3, RAIL_X, 0.1, (SLIDE_A + SLIDE_B) / 2, 0x35e0ff));
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.4 }));
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // cable from the boom tip to the wreck: unit box stretched along z
    const cableGeo = new THREE.BoxGeometry(0.07, 0.07, 1);
    this.geos.push(cableGeo);
    this.cable = new THREE.Mesh(cableGeo, mats.std({ color: 0x1a1a1a, roughness: 0.7, metalness: 0.6 }));
    this.cable.name = 'wreck-tow-cable'; this.cable.visible = false; this.cable.castShadow = false;
    this.group.add(this.cable);
  }

  private sliding(): boolean { return this.slideT % CYCLE < SLIDE_T; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'wreck tow slide pull')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the tow`);
      return;
    }
    this.active = true;
    this.pulls = 0; this.timeLeft = RUN_T; this.slideT = 0; this.slideZ = SLIDE_A; this.slideDir = 1; this.pullCd = 0;
    try {
      this.wreck = this.game.spawnVehicle('sedan', new THREE.Vector3(RAIL_X, 0.9, SLIDE_A), 0, 0x8a4a2a);
      this.wreck.input.handbrake = true;
    } catch { this.wreck = null; }
    this.game.bus.emit('mission', { kind: 'start', id: 'wreck-tow-tug', text: 'Pull only while the wreck slides - 6 clean pulls' });
    this.game.hud.toast('SLIDE PULL', 'Pull while the wreck slides. Ease off when it stops.');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
  }

  private pull() {
    if (!this.active || this.pullCd > 0) return;
    this.pullCd = PULL_CD;
    if (this.sliding()) {
      this.pulls++;
      this.game.hud.toast(`CLEAN PULL ${this.pulls}/6`, 'The slide held the tow');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      if (this.pulls >= 6) this.end(true, 'Six clean pulls - wreck hauled clear');
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('WRECK STOPPED', '-10 seconds - pull on the slide only');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
    }
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'wreck tow slide pulls' });
      this.game.hud.toast('TOW BANKED', `${PAY.job} dollars for 6 clean pulls`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'wreck-tow-tug', text: why });
    } else {
      this.game.hud.toast('TOW OVER', why);
      this.game.bus.emit('mission', { kind: 'fail', id: 'wreck-tow-tug', text: why });
    }
    const w = this.wreck; this.wreck = null;
    if (w && !w.destroyed && this.game.player.vehicle !== w) { try { this.game.removeVehicle(w); } catch { /* already gone */ } }
    this.cable.visible = false;
    this.lampMat.emissiveIntensity = 0.8;
    this.setHud('');
  }

  stop() { if (this.active) this.end(false, 'Tow stopped'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy(): boolean { return this.active; }
  debug() {
    return { active: this.active, visible: this.group.visible, pulls: this.pulls, sliding: this.sliding(), timeLeft: Math.max(0, Math.round(this.timeLeft)), hasWreck: !!this.wreck };
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - PARK_X) ** 2 + (cam.z - PARK_Z) ** 2 > NEAR * NEAR;
    if (!this.active) {
      if (far) { this.group.visible = false; this.setHud(''); return; }
      this.group.visible = true;
      this.lampMat.emissiveIntensity = 0.8 + Math.sin(this.game.time * 2) * 0.25;
      const p = this.game.player.position;
      if (!this.game.dead && (p.x - PARK_X) ** 2 + (p.z - PARK_Z) ** 2 < 81) {
        (this.game as any).interact?.offer({
          id: 'wreck-tow-start', x: PARK_X, y: 1, z: PARK_Z, r: 9, priority: 4, vehicleOk: true,
          label: `Slide pull - ${PAY.petty} dollars entry, 6 clean pulls pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud('');
      return;
    }
    // active: keep visible whatever the camera does
    this.group.visible = true;
    if (this.wreck && this.wreck.destroyed) this.wreck = null;
    this.pullCd = Math.max(0, this.pullCd - d);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(false, 'The tow ran out of road'); return; }
    // slide cycle: wreck glides along the rail, then holds still
    this.slideT += d;
    if (this.sliding()) {
      this.slideZ += this.slideDir * ((SLIDE_B - SLIDE_A) / SLIDE_T) * d;
      if (this.slideZ >= SLIDE_B) { this.slideZ = SLIDE_B; this.slideDir = -1; }
      else if (this.slideZ <= SLIDE_A) { this.slideZ = SLIDE_A; this.slideDir = 1; }
    }
    if (this.wreck && this.game.player.vehicle !== this.wreck) {
      try {
        this.wreck.body.setTranslation({ x: RAIL_X, y: 0.9, z: this.slideZ }, true);
        this.wreck.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        this.wreck.position.set(RAIL_X, 0.9, this.slideZ);
      } catch { this.wreck = null; }
    }
    // cable: boom tip -> wreck front
    if (this.wreck && !this.wreck.destroyed) {
      const dz = this.slideZ - (TRUCK_Z - 2.6), dx = RAIL_X - (TRUCK_X + 1.4);
      const len = Math.hypot(dx, dz);
      this.cable.visible = len > 0.1;
      if (len > 0.1) {
        this.cable.position.set((RAIL_X + TRUCK_X + 1.4) / 2, 2.45, (this.slideZ + TRUCK_Z - 2.6) / 2);
        this.cable.rotation.y = Math.atan2(dx, dz);
        this.cable.scale.set(1, 1, len);
      }
    } else this.cable.visible = false;
    this.lampMat.emissiveIntensity = this.sliding() ? 1.6 + Math.sin(this.game.time * 8) * 0.6 : 0.5;
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    (this.game as any).interact?.offer({
      id: 'wreck-tow-pull', x: p.x, y: p.y + 1, z: p.z, r: 8, priority: 5, vehicleOk: true,
      label: this.sliding() ? `PULL - wreck sliding (${this.pulls}/6)` : `PULL - wreck stopped, -10 seconds (${this.pulls}/6)`,
      act: () => this.pull(),
    });
    const mm = Math.floor(Math.max(0, this.timeLeft) / 60), ss = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`SLIDE PULL ${this.pulls}/6 - ${this.sliding() ? 'sliding' : 'stopped'} - ${mm}:${String(ss).padStart(2, '0')}`);
  }

  dispose() {
    this.disposed = true;
    if (this.active) this.end(false, 'Tow yard closed');
    this.hud?.remove();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.lampMat.dispose();
    delete (this.game as any).wreckTowTug;
  }
}
