import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 94, CZ = 176;
const STREET_Z = 164;
const NEAR = 300;
const NEED = 6;
const PERIOD = 300; // auto-start every 5 real minutes
const RED_T = 2.4, AMBER_T = 1.0, GREEN_T = 3.2, CYCLE = RED_T + AMBER_T + GREEN_T;
type Light = 'red' | 'amber' | 'green';
const _v = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}

/** Midline east race start: the lights are the rival - red, amber and green run on
 *  their own clock, so you launch on green only. Hold 1 s on green for PAY.petty;
 *  launching on amber or red costs 10 s. 6 clean launches pay PAY.job. The rival
 *  car revs in the lane of street z = 164; the light gantry stands on the pavement
 *  south of it, lanes stay free. */
export class MidlineEastRaceStart implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private rival: Vehicle | null = null;
  private starter: CharacterModel | null = null;
  private mergedMesh: THREE.Mesh | null = null;
  private lampMats: Record<Light, THREE.MeshStandardMaterial>;
  private lampMeshes: Record<Light, THREE.Mesh> = {} as Record<Light, THREE.Mesh>;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb03a', size: 9 };
  private running = false;
  private left = 0;
  private launches = 0;
  private cooldown = 0;
  private tickAcc = 0;
  private phase = 0; // seconds into the light cycle
  private lastLight: Light = 'red';
  private lurch = 0;
  private nextAuto = 0;

  constructor(private game: Game) {
    (game as any).midlineEastRaceStart = this;
    this.group.name = 'midline-east-race-start';
    this.game.gfx.scene.add(this.group);
    this.nextAuto = this.game.time + 20;
    this.lampMats = {
      red: mats.unique({ color: 0x330000, emissive: 0xff2222, emissiveIntensity: 0.08, roughness: 0.4 }),
      amber: mats.unique({ color: 0x332200, emissive: 0xffaa00, emissiveIntensity: 0.08, roughness: 0.4 }),
      green: mats.unique({ color: 0x002200, emissive: 0x22ff66, emissiveIntensity: 0.08, roughness: 0.4 }),
    };
    this.build();
    this.applyLight(this.lightAt(0));
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0xffb03a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // steel gantry facing the street (-z), Downtown glass / amber trim, one merged mesh
    part(parts, new THREE.BoxGeometry(1.6, 0.5, 0.5), 0x1c2530, CX, 0.25, CZ);
    for (const dx of [-0.65, 0.65]) {
      part(parts, new THREE.BoxGeometry(0.35, 3.6, 0.35), 0x39424a, CX + dx, 1.8, CZ);
      part(parts, new THREE.BoxGeometry(0.6, 0.4, 0.6), 0x23262c, CX + dx, 0.2, CZ);
    }
    part(parts, new THREE.BoxGeometry(1.7, 2.6, 0.45), 0x1c2530, CX, 2.9, CZ);
    part(parts, new THREE.BoxGeometry(1.7, 0.22, 0.5), 0xffb03a, CX, 4.28, CZ);
    part(parts, new THREE.BoxGeometry(1.7, 0.18, 0.5), 0x35e0ff, CX, 1.55, CZ);
    part(parts, new THREE.BoxGeometry(0.18, 0.3, 0.5), 0xffe0a0, CX - 0.72, 2.9, CZ);
    part(parts, new THREE.BoxGeometry(0.18, 0.3, 0.5), 0xffe0a0, CX + 0.72, 2.9, CZ);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.2 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.mergedMesh = mesh; this.group.add(mesh);
    }
    // three start lamps stacked on the street side, each its own unique material
    const ys: Record<Light, number> = { red: 3.85, amber: 2.9, green: 1.95 };
    for (const k of ['red', 'amber', 'green'] as Light[]) {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.22, 16).rotateX(Math.PI / 2), this.lampMats[k]);
      m.position.set(CX, ys[k], CZ - 0.32); m.castShadow = false;
      this.lampMeshes[k] = m; this.group.add(m);
    }
    // dressing: 3 PropKit props, all on the pavement (x >= 94, z >= 174 - off the streets)
    props.add(this.group, 'neon', { x: CX, y: 5.4, z: CZ + 0.6, rotY: Math.PI, text: 'RACE', color: 0xffb03a });
    props.add(this.group, 'lamp', { x: CX + 5, z: CZ + 3.5, rotY: Math.PI, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 10, z: CZ + 3.5, rotY: Math.PI, color: 0xffb03a });
    // the starter, on the pavement facing the street
    try {
      const m = new CharacterModel(MODELS['man'] ?? MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.53));
      m.object.position.set(CX + 2.2, 0, CZ + 0.6);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.starter = m; this.group.add(m.object);
    } catch { /* starter stays absent; the lamps still carry the start */ }
  }

  private lightAt(phase: number): Light {
    const t = ((phase % CYCLE) + CYCLE) % CYCLE;
    if (t < RED_T) return 'red';
    if (t < RED_T + AMBER_T) return 'amber';
    return 'green';
  }

  private applyLight(l: Light) {
    for (const k of ['red', 'amber', 'green'] as Light[]) {
      this.lampMats[k].emissiveIntensity = k === l ? 2.4 : 0.08;
    }
    if (this.ring) this.ring.setColor(l === 'green' ? 0x22ff66 : l === 'amber' ? 0xffaa00 : 0xff2222);
    this.lastLight = l;
  }

  private dropCar() {
    const c = this.rival; this.rival = null;
    if (!c || c.destroyed || this.game.player.vehicle === c) return;
    try { c.driver = null; c.input.throttle = 0; c.input.steer = 0; c.input.handbrake = true; this.game.removeVehicle(c); } catch { /* gone */ }
  }

  start() {
    if (this.running || this.disposed) return;
    this.running = true;
    this.left = 60 + Math.floor(Math.random() * 31);
    this.launches = 0; this.cooldown = 0; this.tickAcc = 0; this.phase = 0; this.lurch = 0;
    this.dropCar();
    const kind = 'race' in VEHICLE_SPECS ? 'race' : 'sports';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 6, 0.9, STREET_Z - 3.4), Math.PI / 2, 0xffb03a);
      if (v) { v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0; this.rival = v; }
    } catch { /* no car: launches still bank on the lights */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'midline-east-race-start', text: 'Launch on green - 6 clean launches' });
    this.game.hud.toast('MIDLINE EAST RACE', 'Hold on green only - the lights decide');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: _v.set(CX, 1, CZ) });
  }

  stop() { this.endRun(false, 'Start over'); }

  private endRun(ok: boolean, why: string) {
    if (!this.running) return;
    this.running = false;
    this.nextAuto = this.game.time + PERIOD;
    this.setHud(''); this.dropCar();
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'midline-east-race-start' });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'midline east clean start' });
      this.game.hud.toast('START BANKED', `6 clean launches - ${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'midline-east-race-start' });
      this.game.hud.toast('MIDLINE EAST RACE', why);
    }
  }

  private launch() {
    if (!this.running || this.cooldown > 0) return;
    this.cooldown = 1.2;
    const l = this.lightAt(this.phase);
    if (l === 'green') {
      this.launches++; this.lurch = 0.9;
      if (this.rival && !this.rival.destroyed) { this.rival.input.handbrake = false; this.rival.input.throttle = 1; }
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'midline east green launch' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: _v.set(CX, 1, CZ) });
      if (this.launches >= NEED) { this.endRun(true, ''); return; }
      this.game.hud.toast(`CLEAN LAUNCH ${this.launches}/${NEED}`, `+${PAY.petty} dollars - wait for the next green`);
    } else {
      this.left -= 10;
      try { this.game.wanted.addHeat(25); } catch { /* heat optional */ }
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _v.set(CX, 1, CZ) });
      this.game.hud.toast('JUMP START', `${l.toUpperCase()} light - 10 seconds lost`);
      if (this.left <= 0) this.endRun(false, 'Out of time');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    // lights cycle on their own, live or idle - the rival is the clock
    this.phase += d;
    const l = this.lightAt(this.phase);
    if (l !== this.lastLight) this.applyLight(l);
    if (this.starter && dx * dx + dz * dz < 120 * 120) this.starter.update(d);
    // auto-start every 5 real minutes while the camera is near
    if (!this.running && this.game.time >= this.nextAuto) this.start();
    if (!this.game.dead && !this.game.player.vehicle) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
        if (!this.running) {
          (this.game as any).interact?.offer({
            id: 'midline-east-race-start', x: CX, y: 1, z: CZ, r: 12, priority: 3, hold: 1,
            label: `Join the east race - launch on green, ${PAY.job} dollars for 6 clean`,
            act: () => this.start(),
          });
        } else {
          (this.game as any).interact?.offer({
            id: 'midline-east-race-launch', x: CX, y: 1, z: CZ, r: 12, priority: 5, hold: 1,
            label: l === 'green' ? `LAUNCH ON GREEN - ${this.launches}/${NEED}` : `Wait for green - ${l.toUpperCase()} - ${this.launches}/${NEED}`,
            act: () => this.launch(),
          });
        }
        this.game.frameBlips.push(this.blip);
      }
    }
    if (!this.running) { this.setHud(''); return; }
    // 10 Hz tick only while live: clock, cooldown, rival rev / launch burst
    this.tickAcc += d;
    if (this.tickAcc < 0.1) return;
    this.tickAcc = 0;
    this.left -= 0.1; this.cooldown = Math.max(0, this.cooldown - 0.1);
    const c = this.rival;
    if (c && !c.destroyed) {
      if (this.lurch > 0) {
        this.lurch -= 0.1;
        if (this.lurch <= 0) { c.input.handbrake = true; c.input.throttle = 0; }
      } else if (l === 'red' || l === 'amber') {
        c.input.throttle = Math.sin(this.game.time * 14) > 0 ? 0.55 : 0.15; // revving in the lane
        c.input.handbrake = true;
      } else {
        c.input.throttle = 0; c.input.handbrake = true;
      }
    }
    if (this.game.dead || this.left <= 0) { this.endRun(false, 'Out of time'); return; }
    this.setHud(`EAST RACE ${this.launches}/${NEED} - ${Math.ceil(Math.max(0, this.left))}s - ${l.toUpperCase()}`);
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, light: this.lightAt(this.phase), launches: this.launches, left: Math.ceil(Math.max(0, this.left)), cars: this.rival && !this.rival.destroyed ? 1 : 0 };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.dropCar();
    this.ring?.remove(); this.ring = null;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.mergedMesh?.geometry.dispose();
    for (const k of ['red', 'amber', 'green'] as Light[]) {
      this.lampMeshes[k]?.geometry.dispose();
      this.lampMats[k].dispose();
    }
    delete (this.game as any).midlineEastRaceStart;
  }
}
