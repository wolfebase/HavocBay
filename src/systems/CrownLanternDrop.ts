import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

// Crown Heights Lantern Drop: the snap IS the drop. Six paper lanterns hang
// from a stone front on the east pavement of the x=0 street at (12, -396)
// and sway like pendulums. Tap to snap a string only at the sway peak and
// gravity pays - clean fall. Snap slack and the run costs 10 s; snap at dead
// centre and the lantern burns, raising heat. Six clean falls in 150 s pay
// PAY.gig. No drop list, no chasing: watch the sway, time the peak.
const CX = 12, CZ = -396;
const NEAR = 300;
const SESSION = 150;
const GOAL = 6;
const BAR_Y = 5.5;
const HANG_Y = 3.0;
const PEAK = 0.8; // |sin(phase)| at or above this is the peak
const BURNT = 0.3; // |sin(phase)| below this is dead centre
const SWAY_SPEED = 1.35;

function part(hex: number, geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (rx || ry || rz) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
  g.translate(x, y, z);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  return geo;
}

interface Lantern { state: 'hanging' | 'falling' | 'grounded'; x: number; y: number; z: number; az: number; vx: number; vy: number; vz: number; spin: number; landT: number; kind: 'clean' | 'slack' | 'burnt' }

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

export class CrownLanternDrop implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  static spot = [0, 2, -396, 12, 3, -396];
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private lanterns: Lantern[] = [];
  private landRings: InstHandle[] = [];
  private batch!: InstBatch;
  private strings!: InstBatch;
  private ring: InstHandle;
  private lampMat: THREE.MeshStandardMaterial;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#3cdc5a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private geos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private disposed = false;
  private active = false;
  private sessionT = 0;
  private clean = 0;
  private snaps = 0;

  constructor(private game: Game) {
    (game as any).crownLanternDrop = this;
    this.group.name = 'crown-lantern-drop';
    this.runGroup.name = 'crown-lantern-drop-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.lampMat = mats.unique({ color: 0x554411, emissive: 0xffc93c, emissiveIntensity: 1, roughness: 0.4 });
    this.myMats.push(this.lampMat);
    // At rest: only the LANTERN sign and one ring. Front, lanterns and car are run-only (runGroup).
    props.add(this.group, 'neon', { x: CX - 0.75, y: 4.6, z: CZ, rotY: -Math.PI / 2, text: 'LANTERN', color: 0x3cdc5a });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffc93c, owner: this.group });
    this.buildFront();
    this.buildLanterns();
    // Run-only dressing, all east of the kerb (x >= 14, lanes stay free).
    props.add(this.runGroup, 'lamp', { x: 15, z: CZ + 4.5 });
    props.add(this.runGroup, 'floodlight', { x: 15, z: CZ - 4.5, rotY: Math.PI });
    props.add(this.runGroup, 'sign', { x: 14, z: CZ + 6.5, rotY: -Math.PI / 2, text: 'SNAP\nAT PEAK', color: 0x3cdc5a });
    props.add(this.runGroup, 'stall', { x: 17, z: CZ + 2, rotY: -Math.PI / 2, text: 'LANTERN SNAP', color: 0x3cdc5a });
    props.add(this.runGroup, 'cones', { x: 14, z: CZ, rotY: 0.4, color: 0xffc93c });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#c9ff9a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  /** Stone lantern front: plinth, centre pillar with breathing lamp niche, side posts and the hanging bar. */
  private buildFront() {
    const p: THREE.BufferGeometry[] = [];
    p.push(part(0x8a7f6e, new THREE.BoxGeometry(3.2, 0.6, 12.4), CX, 0.3, CZ));
    p.push(part(0x7a6e5e, new THREE.BoxGeometry(3.5, 0.3, 12.7), CX, 0.15, CZ));
    p.push(part(0x8a7f6e, new THREE.BoxGeometry(1.3, 5.2, 1.3), CX, 3.2, CZ));
    p.push(part(0x3cdc5a, new THREE.BoxGeometry(1.45, 0.18, 1.45), CX, 1.2, CZ));
    p.push(part(0xffc93c, new THREE.BoxGeometry(1.45, 0.14, 1.45), CX, 4.6, CZ));
    p.push(part(0x7a6e5e, new THREE.BoxGeometry(0.55, 5.2, 0.55), CX, 3.2, CZ - 5.7));
    p.push(part(0x7a6e5e, new THREE.BoxGeometry(0.55, 5.2, 0.55), CX, 3.2, CZ + 5.7));
    p.push(part(0x3cdc5a, new THREE.BoxGeometry(0.65, 0.14, 0.65), CX, 1.2, CZ - 5.7));
    p.push(part(0x3cdc5a, new THREE.BoxGeometry(0.65, 0.14, 0.65), CX, 1.2, CZ + 5.7));
    p.push(part(0x3a3f45, new THREE.BoxGeometry(0.45, 0.45, 12.2), CX, BAR_Y, CZ));
    p.push(part(0xffc93c, new THREE.BoxGeometry(0.55, 0.2, 0.55), CX, BAR_Y + 0.28, CZ - 6.1));
    p.push(part(0xffc93c, new THREE.BoxGeometry(0.55, 0.2, 0.55), CX, BAR_Y + 0.28, CZ + 6.1));
    p.push(part(0x6b4320, new THREE.BoxGeometry(0.35, 1.1, 1.1), CX - 0.62, 3.7, CZ));
    p.push(part(0x3a3f45, new THREE.CylinderGeometry(0.08, 0.08, 0.7, 8), CX, 6.35, CZ));
    p.push(part(0x7a6e5e, new THREE.CylinderGeometry(0.1, 2.3, 1.15, 4, 1, true), CX, 6.85, CZ, 0, Math.PI / 4, 0));
    p.push(part(0x3cdc5a, new THREE.CylinderGeometry(2.35, 2.35, 0.12, 4), CX, 6.3, CZ, 0, Math.PI / 4, 0));
    p.push(part(0xffc93c, new THREE.SphereGeometry(0.22, 10, 8), CX, 7.55, CZ));
    p.push(part(0x3cdc5a, new THREE.SphereGeometry(0.28, 10, 8), CX, 5.0, CZ - 0.95));
    p.push(part(0x3cdc5a, new THREE.SphereGeometry(0.28, 10, 8), CX, 5.0, CZ + 0.95));
    const geo = merge(p);
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.runGroup.add(mesh);
    const lampGeo = new THREE.SphereGeometry(0.36, 12, 10).scale(1, 1.25, 1);
    this.geos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX - 0.85, 3.7, CZ);
    lamp.castShadow = false;
    this.runGroup.add(lamp);
  }

  /** Six paper lanterns (green, gold caps) in one merged geometry, one InstancedMesh draw; strings are one pole batch. */
  private buildLanterns() {
    const p: THREE.BufferGeometry[] = [];
    p.push(part(0x2f9e5b, new THREE.SphereGeometry(0.85, 12, 9).scale(1, 1.2, 1), 0, 0, 0));
    p.push(part(0x3cdc5a, new THREE.SphereGeometry(0.8, 12, 8).scale(1, 1.15, 1), 0, 0, 0));
    p.push(part(0xffc93c, new THREE.CylinderGeometry(0.22, 0.3, 0.22, 10), 0, 1.08, 0));
    p.push(part(0xffc93c, new THREE.CylinderGeometry(0.3, 0.22, 0.22, 10), 0, -1.08, 0));
    p.push(part(0xffe9a8, new THREE.BoxGeometry(0.75, 0.2, 0.75), 0, -1.3, 0));
    p.push(part(0xffd98a, new THREE.SphereGeometry(0.32, 8, 6), 0, 0, 0));
    const geo = merge(p);
    if (!geo) return;
    this.geos.push(geo);
    const mat = mats.unique({ vertexColors: true, roughness: 0.6, emissive: 0xffb02e, emissiveIntensity: 0.7 });
    this.myMats.push(mat);
    if (!inst.hasKind('crown-snap-lantern')) inst.defineKind('crown-snap-lantern', geo, mat);
    this.batch = inst.batch('crown-snap-lantern', 6, { owner: this.runGroup, color: 0xffffff });
    this.strings = inst.batch('pole', 6, { owner: this.runGroup, color: 0xd8d0b8 });
    for (let i = 0; i < 6; i++) {
      this.lanterns.push({ state: 'hanging', x: CX, y: HANG_Y, z: CZ - 4.5 + i * 1.8, az: CZ - 4.5 + i * 1.8, vx: 0, vy: 0, vz: 0, spin: 0, landT: 0, kind: 'clean' });
      this.landRings.push(inst.add('ring', { x: CX, y: 0.07, z: CZ, scale: 2.2, color: 0x3cdc5a, owner: this.runGroup }));
      this.landRings[i].setVisible(false);
    }
  }

  private phase(i: number, t: number) { return t * SWAY_SPEED + i * 1.15; }
  private target(): number { for (let i = 0; i < this.lanterns.length; i++) if (this.lanterns[i].state === 'hanging') return i; return -1; }
  private swayWord(i: number): string {
    const s = Math.abs(Math.sin(this.phase(i, this.game.time)));
    return s >= PEAK ? 'PEAK - SNAP NOW' : s < BURNT ? 'dead centre - burnt risk' : 'swinging...';
  }

  start() {
    if (this.disposed || this.active) return;
    if (!charge(this.game, PAY.petty, 'crown heights lantern snap')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for the snap drop`);
      return;
    }
    this.active = true;
    this.runGroup.visible = true;
    this.sessionT = SESSION;
    this.clean = 0; this.snaps = 0;
    for (const l of this.lanterns) { l.state = 'hanging'; l.y = HANG_Y; l.vx = l.vy = l.vz = 0; }
    for (const r of this.landRings) r.setVisible(false);
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
    try {
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(6.5, 0.9, CZ + 8), 0, 0x2f9e5b);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-lantern-drop', text: 'Snap lanterns at the sway peak' });
    this.game.hud.toast('LANTERN SNAP DROP', `Snap at the peak - ${GOAL} clean falls pay ${PAY.gig} dollars`);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    for (const l of this.lanterns) { l.state = 'hanging'; l.y = HANG_Y; l.vx = l.vy = l.vz = 0; }
    for (const r of this.landRings) r.setVisible(false);
    this.setHud('');
  }

  busy() { return this.active; }

  private snap(i: number) {
    const l = this.lanterns[i];
    if (!this.active || !l || l.state !== 'hanging') return;
    const s = Math.sin(this.phase(i, this.game.time));
    const mag = Math.abs(s);
    l.kind = mag >= PEAK ? 'clean' : mag < BURNT ? 'burnt' : 'slack';
    l.state = 'falling';
    l.vx = s * 1.1; l.vy = 0; l.vz = Math.cos(this.phase(i, this.game.time)) * 0.3;
    this.snaps++;
    if (l.kind === 'clean') {
      this.clean++;
      this.game.hud.toast('CLEAN SNAP', `${this.clean}/${GOAL} clean falls`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(l.x, 1, l.z) }); } catch { /* optional */ }
      if (this.clean >= GOAL) { this.endRun(true); return; }
    } else if (l.kind === 'burnt') {
      try { this.game.wanted?.addHeat?.(15); } catch { /* wanted optional */ }
      this.game.bus.emit('crime', { kind: 'lantern-burnt', heat: 15, position: new THREE.Vector3(l.x, 1, l.z) });
      this.game.hud.toast('BURNT LANTERN', 'Dead-centre snap - heat rises');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else {
      this.sessionT -= 10;
      this.game.hud.toast('SLACK SNAP', 'Off the peak - 10 s gone');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  private endRun(won: boolean) {
    if (!won) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-lantern-drop' });
      this.game.hud.toast('SNAP DROP OVER', `${this.clean} clean of ${GOAL} - wait for the peak`);
    } else {
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-lantern-drop' });
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'crown heights lantern snap - six clean falls' });
      this.game.hud.toast('CLEAN SNAP DROP', `${PAY.gig} dollars banked`);
    }
    this.stop();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private place(i: number, t: number) {
    const l = this.lanterns[i];
    if (l.state === 'hanging') {
      const ph = this.phase(i, t);
      const sw = Math.sin(ph);
      l.x = CX + sw * 0.5;
      l.z = l.az + Math.cos(ph * 0.7) * 0.16;
      l.y = HANG_Y - Math.abs(sw) * 0.1;
      _e.set(Math.cos(ph * 0.7) * 0.06, ph * 0.25, sw * 0.15);
      _q.setFromEuler(_e);
      _m.compose(_v.set(l.x, l.y, l.z), _q, _s.set(1, 1, 1));
      this.batch.setMatrixAt(i, _m);
      // String: vertical pole from the bar down to the lantern's top cap.
      const topY = l.y + 1.0;
      _e.set(0, 0, 0); _q.setFromEuler(_e);
      _m.compose(_v.set(CX + sw * 0.25, topY, l.az + Math.cos(ph * 0.7) * 0.08), _q, _s.set(0.018, BAR_Y - topY, 0.018));
      this.strings.setMatrixAt(i, _m);
    } else if (l.state === 'falling') {
      _e.set(0, l.spin, 0); _q.setFromEuler(_e);
      _m.compose(_v.set(l.x, l.y, l.z), _q, _s.set(1, 1, 1));
      this.batch.setMatrixAt(i, _m);
      _m.compose(_v.set(-100, -100, -100), _q.identity(), _s.set(0.001, 0.001, 0.001));
      this.strings.setMatrixAt(i, _m);
    } else {
      _e.set(0, l.spin, 0); _q.setFromEuler(_e);
      _m.compose(_v.set(l.x, l.y, l.z), _q, _s.set(1, 1, 1));
      this.batch.setMatrixAt(i, _m);
      _m.compose(_v.set(-100, -100, -100), _q.identity(), _s.set(0.001, 0.001, 0.001));
      this.strings.setMatrixAt(i, _m);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const t = this.game.time;
    this.lampMat.emissiveIntensity = 0.8 + Math.sin(t * 2.3) * 0.35;
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100;

    if (!this.active && !this.game.dead && !this.game.player.vehicle && nearPlayer) {
      (this.game as any).interact?.offer({
        id: 'crown-lantern-drop', x: CX, y: 1, z: CZ, r: 5, priority: 3,
        label: `Start the snap drop - ${PAY.petty} dollars, ${GOAL} peak snaps pay ${PAY.gig} dollars`,
        act: () => this.start(),
      });
    }
    if (this.active) {
      this.sessionT -= d;
      if (this.sessionT <= 0) { this.endRun(false); }
      else {
        const ti = this.target();
        if (ti >= 0 && !this.game.dead && !this.game.player.vehicle) {
          const word = this.swayWord(ti);
          (this.game as any).interact?.offer({
            id: 'crown-lantern-snap', x: CX, y: 1, z: CZ, r: 5, priority: 5,
            label: word.startsWith('PEAK') ? `Snap lantern ${ti + 1} - PEAK!` : `Snap lantern ${ti + 1} - ${word}`,
            act: () => this.snap(ti),
          });
          this.setHud(`LANTERN ${this.clean}/${GOAL} - ${word} - ${Math.ceil(this.sessionT)}s`);
        } else {
          this.setHud(`LANTERN ${this.clean}/${GOAL} - lanterns resetting - ${Math.ceil(this.sessionT)}s`);
        }
      }
    } else {
      this.setHud('');
      this.game.frameBlips.push(this.blip);
    }

    if (!this.active) return; // at rest: sign + ring only, no lantern work
    for (let i = 0; i < this.lanterns.length; i++) {
      const l = this.lanterns[i];
      if (l.state === 'falling') {
        l.vy -= 9.8 * d;
        l.y += l.vy * d; l.x += l.vx * d; l.z += l.vz * d; l.spin += d * 3;
        if (l.y <= 0.9) {
          l.state = 'grounded'; l.y = 0.9; l.landT = 1.4;
          this.landRings[i].set(l.x, 0.07, l.z, 2.2);
          this.landRings[i].setColor(l.kind === 'clean' ? 0x3cdc5a : l.kind === 'burnt' ? 0xff5040 : 0xffc93c);
          this.landRings[i].setVisible(true);
          if (l.kind === 'burnt') this.batch.setColorAt(i, _c.setHex(0x333333));
          else if (l.kind === 'slack') this.batch.setColorAt(i, _c.setHex(0xffd98a));
        }
      } else if (l.state === 'grounded') {
        l.landT -= d;
        if (l.landT <= 0) {
          l.state = 'hanging'; l.y = HANG_Y; l.vx = l.vy = l.vz = 0; l.spin = 0;
          this.batch.setColorAt(i, _c.setHex(0xffffff));
          this.landRings[i].setVisible(false);
        }
      }
      this.place(i, t);
    }
  }

  debug() {
    let hanging = 0, falling = 0, grounded = 0;
    for (const l of this.lanterns) { if (l.state === 'hanging') hanging++; else if (l.state === 'falling') falling++; else grounded++; }
    return { active: this.active, visible: this.group.visible, clean: this.clean, snaps: this.snaps, hanging, falling, grounded, sessionLeft: Math.max(0, Math.round(this.sessionT)) };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.batch?.dispose();
    this.strings?.dispose();
    this.ring.remove();
    for (const r of this.landRings) r.remove();
    this.landRings.length = 0;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    for (const m of this.myMats) m.dispose();
    this.myMats.length = 0;
    delete (this.game as any).crownLanternDrop;
  }
}
