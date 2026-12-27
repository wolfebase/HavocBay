/**
 * S3596 / S4189 - Neon Squid Hunt, now the hunt kit is one batch (Palm Flats).
 * Show spot: 368,2,-1,15,368,2,12
 * A stucco dock front (coral posts, brass sweep lamp, lettered neon SQUID sign)
 * on sand at (368, 12). The lamp is the lure: it sweeps the sand in front of
 * the dock and a glow only answers while the lamp is on it. Pay PAY.petty at
 * the desk for a 120-second Sweep Catch: hold 1 s on a glow while the lamp
 * is on it for PAY.petty; a dark catch costs 10 s. Six swept catches bank
 * PAY.job. At rest only the dock front and one 3 m ring show.
 * Batch: standing front, buoys and PropKit parts merge into ONE vertex-colour
 * mesh plus ONE glow mesh; the six moving glows are ONE InstancedMesh. Four
 * materials in this file: lit, glow, sign, beam (spare).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import type { Vehicle } from '../entities/Vehicle';

const CX = 368, CZ = 12;
const HUNT_SECS = 120, NEED = 6, DARK_COST = 10;
const LAMP_X = CX, LAMP_Z = CZ - 0.6, LAMP_Y = 3.3;
const SWEEP_HALF = 1.05, LIT_COS = 0.93; // lamp half-sweep and glow lit cone
const SLOTS: readonly (readonly [number, number])[] = [
  [CX - 7, CZ - 1.8], [CX - 4.2, CZ - 1.8], [CX - 1.4, CZ - 1.8],
  [CX + 1.4, CZ - 1.8], [CX + 4.2, CZ - 1.8], [CX + 7, CZ - 1.8],
  [CX - 5.6, CZ - 0.6], [CX + 5.6, CZ - 0.6], [CX, CZ - 2.6],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => tint(flat(new THREE.BoxGeometry(w, h, d).translate(x, y, z)), hex);
const cyl = (rt: number, rb: number, h: number, seg: number, x: number, y: number, z: number, hex: number) => tint(flat(new THREE.CylinderGeometry(rt, rb, h, seg).translate(x, y, z)), hex);

const _m4 = new THREE.Matrix4(), _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _s = new THREE.Vector3(1, 1, 1);

interface Glow { x: number; z: number; phase: number; lastY: number; lastS: number }

export class NeonSquidHunt implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private lit = mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.1 });
  private glowMat = mats.unique({ color: 0x1a2b33, emissive: 0x22e6ff, emissiveIntensity: 1.2 });
  private beamMat = mats.uniqueBasic({ color: 0x7df3ff, transparent: true, opacity: 0.22, depthWrite: false });
  private signMat!: THREE.MeshBasicMaterial;
  private signTex!: THREE.CanvasTexture;
  private ring!: InstHandle;
  private lampPivot = new THREE.Group();
  private beam!: THREE.Mesh;
  private glowsMesh!: THREE.InstancedMesh;
  private glows: Glow[] = [];
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private hunting = false;
  private left = 0;
  private caught = 0;
  private sweepT = 0;
  private myGeos: THREE.BufferGeometry[] = [];
  private glowGeo!: THREE.SphereGeometry;
  private beamGeo!: THREE.BoxGeometry;
  private lastSweepShown = NaN;
  private lastBeamShown = NaN;
  private lastGlowI = NaN;
  private glowsShown: boolean | null = null;
  private beamShown: boolean | null = null;
  private ringShown: boolean | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#22e6ff', size: 10 };

  constructor(private game: Game) {
    (game as any).neonSquidHunt = this;
    this.group.name = 'neon-squid-hunt';
    game.gfx.scene.add(this.group);
    this.glowGeo = new THREE.SphereGeometry(0.45, 12, 9);
    this.myGeos.push(this.glowGeo);
    this.buildFront();
    this.buildLamp();
    this.buildGlows();
    this.buildSign();
    this.buildPeopleAndCar();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x22e6ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8f4ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private setGroupVisible(v: boolean) { if (this.group.visible !== v) this.group.visible = v; }
  private setRingVisible(v: boolean) { if (this.ringShown !== v) { this.ringShown = v; this.ring.setVisible(v); } }
  private setGlowsVisible(v: boolean) { if (this.glowsShown !== v) { this.glowsShown = v; this.glowsMesh.visible = v; } }
  private setBeamVisible(v: boolean) { if (this.beamShown !== v) { this.beamShown = v; this.beam.visible = v; } }

  /** Clone one PropKit part into the standing (lit) or glow batch, in world place. */
  private mergeProp(kind: Parameters<typeof props.geometry>[0], color: number, x: number, y: number, z: number, rotY: number, standing: THREE.BufferGeometry[], glowParts: THREE.BufferGeometry[]) {
    const b = props.geometry(kind, color);
    _m4.compose(_v.set(x, y, z), _q.setFromEuler(_e.set(0, rotY, 0)), _s.set(1, 1, 1));
    for (const [src, out] of [[b.lit, standing], [b.metal, standing], [b.glow, glowParts]] as const) {
      if (!src) continue;
      const g = src.clone(); g.applyMatrix4(_m4); out.push(g);
    }
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [
      box(17, 0.08, 4.4, CX, 0.04, CZ - 1.6, 0xe8d5a8),          // sand strip in front
      box(12.4, 0.3, 3.2, CX, 0.15, CZ + 0.6, 0x8a6a44),          // dock deck
      box(12, 3, 0.4, CX, 1.5, CZ - 0.6, 0xf2e6cf),              // stucco front
      box(12.2, 0.28, 0.5, CX, 3.12, CZ - 0.6, 0xff6a4a),        // coral trim
      box(10, 1.0, 0.6, CX, 0.65, CZ - 1.05, 0x1f9aa8),          // turquoise counter
      box(12.6, 0.18, 2.4, CX, 3.42, CZ - 0.6, 0x9a7b52),        // roof slab
      box(12.6, 0.12, 0.3, CX, 3.28, CZ - 1.75, 0xff6a4a),       // coral roof edge
      cyl(0.18, 0.18, 3.1, 8, CX - 5.4, 1.55, CZ - 1.1, 0xff6a4a),
      cyl(0.18, 0.18, 3.1, 8, CX + 5.4, 1.55, CZ - 1.1, 0xff6a4a),
      cyl(0.16, 0.16, 3.1, 8, CX - 2.7, 1.55, CZ - 1.1, 0xff6a4a),
      cyl(0.16, 0.16, 3.1, 8, CX + 2.7, 1.55, CZ - 1.1, 0xff6a4a),
      cyl(0.07, 0.07, 0.9, 6, CX - 4.6, 2.8, CZ - 0.4, 0xc9a227), // brass finials
      cyl(0.07, 0.07, 0.9, 6, CX + 4.6, 2.8, CZ - 0.4, 0xc9a227),
      box(2.2, 1.1, 0.16, CX - 3.2, 1.9, CZ - 0.82, 0x2a4a5a),    // shutter
      box(2.2, 1.1, 0.16, CX + 3.2, 1.9, CZ - 0.82, 0x2a4a5a),
      cyl(0.5, 0.38, 0.55, 8, CX - 6.6, 0.28, CZ - 1.8, 0x1f9aa8), // turquoise pots
      cyl(0.5, 0.38, 0.55, 8, CX + 6.6, 0.28, CZ - 1.8, 0x1f9aa8),
    ];
    // Standing buoys along the sand edge, merged into the same batch.
    for (let i = 0; i < 8; i++) {
      const bx = CX - 8 + i * (16 / 7), coral = i % 2 === 0;
      const col = coral ? 0xff6a4a : 0x1f9aa8;
      parts.push(
        cyl(0.32, 0.38, 0.5, 10, bx, 0.25, CZ - 2.9, col),
        cyl(0.02, 0.3, 0.45, 8, bx, 0.72, CZ - 2.9, col),
        cyl(0.05, 0.05, 0.5, 6, bx, 0.95, CZ - 2.9, 0xc9a227),
        cyl(0.09, 0.09, 0.18, 6, bx, 1.22, CZ - 2.9, 0xfff2b0),
      );
    }
    const glowParts: THREE.BufferGeometry[] = [];
    this.mergeProp('neon', 0x22e6ff, CX, 2.45, CZ - 0.82, Math.PI, parts, glowParts);
    this.mergeProp('lamp', 0xffd98a, CX - 5.6, 0, CZ + 1.4, 0, parts, glowParts);
    this.mergeProp('desk', 0x1f9aa8, CX + 4.6, 0, CZ + 0.9, Math.PI, parts, glowParts);
    this.mergeProp('stall', 0xff6a4a, CX - 7.6, 0, CZ + 0.8, Math.PI, parts, glowParts);
    this.mergeProp('floodlight', 0xffd98a, CX + 7.6, 0, CZ + 1.4, 0, parts, glowParts);
    this.mergeProp('barrels', 0x1f9aa8, CX - 9.2, 0, CZ - 0.2, 0, parts, glowParts);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, this.lit);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const ggeo = mergeGeometries(glowParts, false);
    glowParts.forEach((g) => g.dispose());
    if (ggeo) {
      this.myGeos.push(ggeo);
      const mesh = new THREE.Mesh(ggeo, this.glowMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private buildSign() {
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 171;
    const c = cv.getContext('2d')!;
    c.fillStyle = '#0a0b10'; c.fillRect(0, 0, 512, 171);
    c.font = '700 118px Rajdhani, "Arial Narrow", sans-serif';
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.lineJoin = 'round'; c.shadowColor = '#22e6ff'; c.shadowBlur = 18;
    c.strokeStyle = 'rgba(34,230,255,0.9)'; c.lineWidth = 7;
    c.strokeText('SQUID', 256, 90); c.strokeText('SQUID', 256, 90);
    c.shadowBlur = 0; c.strokeStyle = '#ffeef6'; c.lineWidth = 2;
    c.strokeText('SQUID', 256, 90);
    this.signTex = new THREE.CanvasTexture(cv);
    this.signTex.colorSpace = THREE.SRGBColorSpace; this.signTex.anisotropy = 4;
    this.signMat = mats.uniqueBasic({ map: this.signTex, toneMapped: false });
    const geo = new THREE.PlaneGeometry(3, 1);
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, this.signMat);
    mesh.position.set(CX, 2.45, CZ - 0.88); mesh.rotation.y = Math.PI;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildLamp() {
    this.lampPivot.position.set(LAMP_X, LAMP_Y, LAMP_Z);
    const head = new THREE.Mesh(this.glowGeo, this.glowMat);
    head.scale.set(1.4, 0.8, 1);
    this.lampPivot.add(head);
    const armGeo = new THREE.CylinderGeometry(0.06, 0.06, 0.5, 6);
    this.myGeos.push(armGeo);
    const arm = new THREE.Mesh(armGeo, this.beamMat);
    arm.rotation.z = Math.PI / 2; arm.position.set(-0.5, 0, 0);
    this.lampPivot.add(arm);
    this.group.add(this.lampPivot);
    this.beamGeo = new THREE.BoxGeometry(0.4, 0.07, 8);
    this.myGeos.push(this.beamGeo);
    this.beam = new THREE.Mesh(this.beamGeo, this.beamMat);
    this.setBeamVisible(false);
    this.group.add(this.beam);
  }

  private buildGlows() {
    this.glowsMesh = new THREE.InstancedMesh(this.glowGeo, this.glowMat, NEED);
    this.glowsMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.glowsMesh.castShadow = false;
    this.glowsMesh.matrixAutoUpdate = false;
    for (let i = 0; i < NEED; i++) {
      this.glows.push({ x: SLOTS[i][0], z: SLOTS[i][1], phase: i * 1.1, lastY: NaN, lastS: NaN });
      _m4.makeScale(0, 0, 0);
      this.glowsMesh.setMatrixAt(i, _m4);
    }
    this.glowsMesh.instanceMatrix.needsUpdate = true;
    this.glowsShown = false; this.glowsMesh.visible = false;
    this.group.add(this.glowsMesh);
  }

  private buildPeopleAndCar() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.37));
    m.object.position.set(CX - 3.2, 0, CZ + 0.9);
    m.object.rotation.y = Math.PI;
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
    this.ped = m;
    // One real parked car at the kerb (6.5 m off the z = 0 centre line).
    this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 13, 0.9, 6.5), Math.PI / 2, 0x1f9aa8);
    this.car.input.handbrake = true;
  }

  private sweepAngle(): number { return Math.sin(this.sweepT) * SWEEP_HALF; }
  private raining(): boolean { return (this.game as any).weather?.raining === true; }

  private isLit(g: Glow): boolean {
    const a = this.sweepAngle();
    const dx = g.x - LAMP_X, dz = g.z - LAMP_Z;
    const d2 = dx * dx + dz * dz;
    if (d2 < 2.25 || d2 > 81) return false;
    const d = Math.sqrt(d2);
    return (Math.sin(a) * dx - Math.cos(a) * dz) / d > LIT_COS;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private startHunt() {
    if (this.hunting) return;
    if (!charge(this.game, PAY.petty, 'neon squid hunt')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to hunt`);
      return;
    }
    this.hunting = true; this.left = HUNT_SECS; this.caught = 0;
    for (let i = 0; i < this.glows.length; i++) {
      this.glows[i].x = SLOTS[i][0]; this.glows[i].z = SLOTS[i][1];
      this.glows[i].lastY = NaN; this.glows[i].lastS = NaN;
    }
    this.setGlowsVisible(true);
    this.setBeamVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-squid-hunt', text: 'Sweep Catch: 6 glows in the lamp sweep' });
    this.game.hud.toast('SWEEP CATCH', `Catch ${NEED} glows while the lamp is on them - ${PAY.job} dollars for all`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private tryCatch(i: number) {
    if (!this.hunting) return;
    const g = this.glows[i];
    if (!g) return;
    if (this.isLit(g)) {
      this.caught++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'swept squid glow' });
      this.game.hud.toast(`SWEPT ${this.caught}/${NEED}`, `+${PAY.petty} dollars - in the lamp`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(g.x, 1, g.z) });
      if (this.caught >= NEED) { this.endHunt(true); return; }
      let slot = SLOTS[Math.floor(Math.random() * SLOTS.length)];
      if (Math.abs(slot[0] - g.x) < 0.1 && Math.abs(slot[1] - g.z) < 0.1) slot = SLOTS[(SLOTS.indexOf(slot) + 3) % SLOTS.length];
      g.x = slot[0]; g.z = slot[1]; g.lastY = NaN; g.lastS = NaN;
    } else {
      this.left = Math.max(0, this.left - DARK_COST);
      this.game.hud.toast('DARK CATCH', `The lamp was not on it - ${DARK_COST} seconds lost`);
    }
  }

  private endHunt(ok: boolean) {
    if (!this.hunting) return;
    this.hunting = false;
    this.setBeamVisible(false);
    this.setGlowsVisible(false);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'neon-squid-hunt' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'sweep catch - six swept glows' });
      this.game.hud.toast('HUNT BANKED', `Six swept glows - +${PAY.job} dollars`);
    } else {
      this.game.hud.toast('HUNT OVER', `${this.caught} swept - ${PAY.job} dollars needs ${NEED}`);
    }
    this.setHud('');
  }

  busy() { return this.hunting; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > 300 * 300) { this.setGroupVisible(false); this.setHud(''); return; }
    this.setGroupVisible(true);
    const d = Math.min(dt, 0.05);
    this.sweepT += d * 0.85 * (this.raining() ? 0.7 : 1);
    const a = this.sweepAngle();
    if (a !== this.lastSweepShown) { this.lastSweepShown = a; this.lampPivot.rotation.y = -a; }
    const glowI = this.hunting ? 1.6 + Math.sin(this.game.time * 5) * 0.7 : 1.0 + Math.sin(this.game.time * 2) * 0.25;
    if (Math.abs(glowI - this.lastGlowI) > 0.01) { this.lastGlowI = glowI; this.glowMat.emissiveIntensity = glowI; }
    if (this.hunting) {
      if (a !== this.lastBeamShown) {
        this.lastBeamShown = a;
        this.beam.position.set(LAMP_X + Math.sin(a) * 4, LAMP_Y - 0.35, LAMP_Z - Math.cos(a) * 4);
        this.beam.rotation.y = -a;
      }
      let wrote = false;
      for (let i = 0; i < this.glows.length; i++) {
        const g = this.glows[i];
        const y = 0.55 + Math.sin(this.game.time * 2 + g.phase) * 0.12;
        const s = this.isLit(g) ? 1.35 + Math.sin(this.game.time * 8 + g.phase) * 0.15 : 0.75;
        if (Math.abs(y - g.lastY) > 0.001 || Math.abs(s - g.lastS) > 0.001) {
          g.lastY = y; g.lastS = s; wrote = true;
          _m4.compose(_v.set(g.x, y, g.z), _q.identity(), _s.set(s, s, s));
          this.glowsMesh.setMatrixAt(i, _m4);
        }
      }
      if (wrote) this.glowsMesh.instanceMatrix.needsUpdate = true;
    }
    const p = this.game.player.position;
    const nearDock = Math.hypot(p.x - CX, p.z - CZ) < 7;
    if (!this.hunting) {
      this.setRingVisible(nearDock);
      if (nearDock && Math.hypot(p.x - CX, p.z - CZ) < 9) this.game.frameBlips.push(this.blip);
      this.setHud(nearDock ? `Squid Hunt - ${PAY.petty} dollars entry, ${NEED} swept glows pays ${PAY.job} dollars` : '');
      if (!this.game.player.vehicle && !this.game.dead && nearDock) {
        (this.game as any).interact?.offer({
          id: 'neon-squid-start', x: CX, y: 1, z: CZ, r: 7, priority: 3, hold: 1,
          label: `Start the Sweep Catch - ${PAY.petty} dollars, ${NEED} glows pays ${PAY.job} dollars`,
          act: () => this.startHunt(),
        });
      }
      if (dx * dx + dz * dz < 120 * 120 && this.ped) this.ped.update(dt);
      return;
    }
    this.setRingVisible(false);
    this.left -= d;
    if (this.left <= 0 || this.game.dead) { this.endHunt(false); return; }
    const nearGlow = !this.game.player.vehicle && !this.game.dead;
    for (let i = 0; i < this.glows.length; i++) {
      const g = this.glows[i];
      this.blip.x = g.x; this.blip.z = g.z;
      if (nearGlow && Math.hypot(p.x - g.x, p.z - g.z) < 4.5) {
        (this.game as any).interact?.offer({
          id: `neon-squid-glow-${i}`, x: g.x, y: 1, z: g.z, r: 4.5, priority: 4, hold: 1,
          label: this.isLit(g) ? `Catch glow ${this.caught + 1}/${NEED} - lamp is on it! +${PAY.petty} dollars` : `Catch glow ${this.caught + 1}/${NEED} - wait for the lamp sweep`,
          act: () => this.tryCatch(i),
        });
      }
    }
    this.game.frameBlips.push(this.blip);
    this.setHud(`SWEEP CATCH ${this.caught}/${NEED} - ${Math.ceil(this.left)} s left${this.raining() ? ' - rain slows the sweep' : ''}`);
    if (dx * dx + dz * dz < 120 * 120 && this.ped) this.ped.update(dt);
  }

  debug() {
    return { active: this.hunting, visible: this.group.visible, hunting: this.hunting, caught: this.caught, left: this.hunting ? Math.ceil(this.left) : 0, sweep: +this.sweepAngle().toFixed(2), x: CX, z: CZ };
  }

  dispose() {
    this.disposed = true;
    this.hunting = false;
    this.setHud(''); this.hud?.remove(); this.hud = null;
    this.ring.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.glowMat.dispose(); this.beamMat.dispose();
    if (this.signMat) this.signMat.dispose();
    if (this.signTex) this.signTex.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).neonSquidHunt;
  }
}
