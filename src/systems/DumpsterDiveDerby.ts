/**
 * Dumpster Dive Derby - the dive bay at (95, -223), on the pavement east of
 * the x = 82 street. One offer starts a 120-second derby: hold for 1 s to
 * dive, but only an open lid pays (PAY.petty). A shut-lid dive still goes in
 * but costs 10 s. Six open-lid dives bank PAY.job. The swinging lid is the
 * whole game: watch it, time the dive, do not dive on the bell.
 * One merged bay mesh (vertex colours), two lids, six PropKit props, one
 * breathing lamp material, one ring. Far (> 300 m) update() does nothing.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props, chamferBox } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 95, CZ = -223; // pavement 13 m east of the x = 82 road, ground y 0
const NEAR = 300;
const DURATION = 120;
const GOAL = 6;
const HOLD_S = 1;
const WORK_R = 4.5;
const START_R = 7;
const PENALTY_S = 10;
const OPEN_S = 7;   // lid fully open this long
const SHUT_S = 3.5;  // then shut this long, then it swings open again
const COOLDOWN = 20;
const DIVE_X = 95, DIVE_Z = -225; // the swinging-lid dumpster

const GREEN = 0x2f8f52, GREEN_DK = 0x1f6b3d, STEEL = 0x5d666e, STEEL_DK = 0x33393f,
  AMBER = 0xe8a21c, WOOD = 0x9a6b3a, WHEEL = 0x18191b, TRIM = 0xbfd3c6;

export class DumpsterDiveDerby implements System {
  static anchor = { x: CX, z: CZ, r: 30 };

  private group = new THREE.Group();
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: DIVE_X, z: DIVE_Z, color: '#ffd23f', size: 9 };
  private bayGeo: THREE.BufferGeometry | null = null;
  private lidGeo: THREE.BufferGeometry | null = null;
  private lidMat: THREE.MeshStandardMaterial | null = null;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private prizeMat: THREE.MeshBasicMaterial | null = null;
  private lidA: THREE.Mesh | null = null;
  private lidB: THREE.Mesh | null = null;
  private state: 'idle' | 'active' = 'idle';
  private dives = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private lidOpen = true;
  private lidTimer = OPEN_S;
  private t = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).dumpsterDiveDerby = this;
    this.group.name = 'dumpster-dive-bay';
    this.group.userData.noBatch = true;
    this.buildBay();
    this.buildLids();
    this.buildProps();
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: DIVE_X, y: 0.05, z: DIVE_Z, scale: 2.8, color: 0xffd23f, owner: this.group });
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.finish(false, 'Knocked out'); });
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return { active: this.state === 'active', visible: this.group.visible, state: this.state, dives: this.dives, lidOpen: this.lidOpen, timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0 };
  }

  private paint(g0: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const g = g0.index ? g0.toNonIndexed() : g0;
    g.deleteAttribute('uv');
    const c = new THREE.Color(hex);
    const n = g.attributes.position.count;
    const a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    return g;
  }

  private box(x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number): THREE.BufferGeometry {
    return this.paint(new THREE.BoxGeometry(sx, sy, sz).toNonIndexed().translate(x, y, z), hex);
  }

  private dumpsterParts(x: number, z: number, parts: THREE.BufferGeometry[]) {
    parts.push(this.paint(chamferBox(2.2, 1.05, 1.15, 0.06).translate(x, 0.6, z), GREEN));
    parts.push(this.box(x, 1.12, z, 2.3, 0.07, 1.25, STEEL_DK));
    parts.push(this.box(x, 0.09, z, 2.3, 0.12, 1.25, STEEL_DK));
    parts.push(this.box(x, 0.62, z - 0.6, 2.24, 0.5, 0.05, GREEN_DK));
    for (const dz of [-0.38, 0.38]) for (const dx of [-0.85, -0.28, 0.28, 0.85])
      parts.push(this.box(x + dx, 0.62, z + dz, 0.09, 0.85, 0.04, STEEL));
    for (const dx of [-0.9, 0.9]) for (const dz of [-0.42, 0.42])
      parts.push(this.box(x + dx, 0.18, z + dz, 0.3, 0.36, 0.3, WHEEL));
    parts.push(this.box(x, 0.62, z - 0.66, 0.5, 0.08, 0.08, AMBER));
  }

  private buildBay() {
    const parts: THREE.BufferGeometry[] = [];
    // dive platform + green bay frame, kept off the road lanes (x >= 93)
    parts.push(this.box(CX, 0.04, CZ, 6.4, 0.08, 10.4, 0x4b545c));
    parts.push(this.box(CX, 0.06, CZ, 5.6, 0.04, 9.6, STEEL_DK));
    for (const dx of [-3.1, 3.1]) for (const dz of [-4.9, 4.9]) {
      parts.push(this.box(CX + dx, 1.45, CZ + dz, 0.22, 2.9, 0.22, GREEN_DK));
      parts.push(this.box(CX + dx, 2.85, CZ + dz, 0.3, 0.12, 0.3, AMBER));
    }
    parts.push(this.box(CX, 2.95, CZ, 6.6, 0.16, 10.2, GREEN));
    parts.push(this.box(CX, 3.12, CZ, 6.6, 0.08, 10.2, TRIM));
    parts.push(this.box(CX - 3.15, 1.6, CZ, 0.1, 2.6, 9.8, GREEN_DK));
    // amber trim strip along the platform edge facing the road
    parts.push(this.box(91.9, 0.1, CZ, 0.12, 0.12, 9.8, AMBER));
    this.dumpsterParts(DIVE_X, DIVE_Z, parts);
    this.dumpsterParts(95, -221.5, parts);
    // stepladder leaning on the dive dumpster (amber rails, steel steps)
    const lx = 93.6, lz = -225.6;
    for (const dx of [-0.28, 0.28]) parts.push(this.box(lx + dx, 0.85, lz, 0.07, 1.7, 0.07, AMBER));
    for (const y of [0.35, 0.85, 1.3]) parts.push(this.box(lx, y, lz, 0.62, 0.07, 0.07, STEEL));
    parts.push(this.box(lx, 1.62, lz, 0.62, 0.07, 0.07, AMBER));
    parts.push(this.box(lx, 0.06, lz - 0.3, 0.7, 0.12, 0.5, STEEL_DK));
    // prop stick holding the second dumpster's lid open
    const stick = new THREE.BoxGeometry(0.06, 1.05, 0.06);
    stick.rotateX(-0.7); stick.translate(95, 0.75, -222.05);
    parts.push(this.paint(stick, WOOD));
    // prize crate on the east side
    parts.push(this.paint(chamferBox(1.15, 1.05, 1.15, 0.05).translate(97.6, 0.6, -225), WOOD));
    parts.push(this.box(97.6, 1.12, -225, 1.22, 0.08, 1.22, AMBER));
    parts.push(this.box(97.6, 0.6, -225, 0.08, 1.06, 1.06, STEEL_DK));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.bayGeo = merged;
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // bay lamp head: the one unique emissive material, breathing in update()
    this.lampMat = mats.unique({ color: 0x332211, emissive: 0xffb32a, emissiveIntensity: 1.2 });
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.18, 0.3), this.lampMat);
    lamp.position.set(94.2, 3.05, CZ); lamp.castShadow = false; lamp.userData.noBatch = true;
    this.group.add(lamp);
    // prize crate glow strip
    this.prizeMat = mats.basic({ color: 0xffc94d });
    const strip = new THREE.Mesh(new THREE.BoxGeometry(1.16, 0.08, 0.06), this.prizeMat);
    strip.position.set(97.6, 1.02, -224.4); strip.castShadow = false; strip.userData.noBatch = true;
    this.group.add(strip);
  }

  private buildLids() {
    this.lidGeo = new THREE.BoxGeometry(2.05, 0.06, 1.15).toNonIndexed().translate(0, 0, 0.575);
    this.lidMat = mats.std({ color: 0x2f8f52, roughness: 0.55, metalness: 0.35 });
    const make = (x: number, z: number) => {
      const lid = new THREE.Mesh(this.lidGeo!, this.lidMat!);
      lid.position.set(x, 1.16, z - 0.575);
      lid.castShadow = false; lid.userData.noBatch = true;
      this.group.add(lid);
      return lid;
    };
    this.lidA = make(DIVE_X, DIVE_Z);
    this.lidB = make(95, -221.5);
    this.lidB.rotation.x = -1.15; // propped open on the stick
  }

  private buildProps() {
    const west = -Math.PI / 2;
    props.add(this.group, 'neon', { x: 93.6, y: 3.6, z: -229.2, rotY: west, text: 'DIVE', color: 0x2fe08a });
    props.add(this.group, 'lamp', { x: 96.6, z: -228.6 });
    props.add(this.group, 'floodlight', { x: 93.4, z: -218.6, rotY: Math.PI / 2, color: 0xffd23f });
    props.add(this.group, 'stall', { x: 98.4, z: -219.2, rotY: west, text: 'DIVE BAY', color: 0x2f8f52 });
    props.add(this.group, 'sign', { x: 93.2, z: -226.8, rotY: west, text: 'OPEN LID\nPAYS', color: 0x2f8f52 });
    props.add(this.group, 'crates', { x: 97.8, z: -226.8, rotY: 0.3, color: 0xe8a21c });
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

  private startDerby() {
    if (this.state === 'active' || this.cooldown > 0) return;
    this.state = 'active';
    this.dives = 0;
    this.timeLeft = DURATION;
    this.lidOpen = true; this.lidTimer = OPEN_S;
    this.game.bus.emit('mission', { kind: 'start', id: 'dumpster-dive-derby', text: 'Six open-lid dives in 120 seconds' });
    this.game.hud.toast('DIVE DERBY', `Six open-lid dives - finish pays ${PAY.job} dollars`);
    this.snd('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private dive() {
    if (this.state !== 'active') return;
    if (this.lidOpen) {
      this.dives++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'open-lid dive' });
      this.game.hud.toast(`DIVE ${this.dives}/${GOAL}`, `Open lid - +${PAY.petty} dollars`);
      this.snd('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
      if (this.dives >= GOAL) this.finish(true);
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY_S);
      this.game.hud.toast('LID SHUT', `Dove into a shut lid - -${PENALTY_S} seconds`);
      this.snd('/assets/audio/kenney-interface-sounds/error_004.ogg');
      if (this.timeLeft <= 0) this.finish(false, 'Out of time');
    }
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'dumpster dive derby complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'dumpster-dive-derby' });
      this.game.hud.toast('DERBY BANKED', `Six open-lid dives - bonus +${PAY.job} dollars`);
      this.snd('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'dumpster-dive-derby' });
      this.game.hud.toast('DERBY FAILED', why || 'Out of time - the lid won');
    }
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private updateLid(dt: number) {
    this.lidTimer -= dt;
    if (this.lidTimer <= 0) {
      this.lidOpen = !this.lidOpen;
      this.lidTimer = this.lidOpen ? OPEN_S : SHUT_S;
    }
    if (this.lidA) {
      const want = this.lidOpen ? -1.85 : 0;
      this.lidA.rotation.x += (want - this.lidA.rotation.x) * Math.min(1, dt * 6);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    if (this.cooldown > 0) this.cooldown -= d;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    this.t += d;
    this.updateLid(d);
    if (this.lampMat) this.lampMat.emissiveIntensity = 1.15 + Math.sin(this.t * 2.2) * 0.55;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Knocked out');
      this.setHud('');
      return;
    }
    if (this.state !== 'active') {
      const near = Math.hypot(p.x - CX, p.z - CZ) < START_R;
      this.ring.setVisible(true);
      this.ring.set(DIVE_X, 0.05, DIVE_Z, 2.8);
      this.ring.setColor(this.lidOpen ? 0xffd23f : 0xff4444);
      if (this.cooldown > 0) {
        this.setHud(near ? `DIVE BAY - back in ${Math.ceil(this.cooldown)}s` : '');
        return;
      }
      this.setHud(near ? `DIVE BAY - six open-lid dives pay ${PAY.job} dollars` : '');
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && near) {
        inter.offer({
          id: 'dumpster-derby-start', x: DIVE_X, y: 1, z: DIVE_Z, r: START_R, priority: 4,
          label: `Start dive derby - six open-lid dives, finish pays ${PAY.job} dollars`,
          act: () => this.startDerby(),
        });
      }
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the lid won'); return; }
    this.game.frameBlips.push(this.blip);
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60);
    const secs = String(Math.floor(Math.max(0, this.timeLeft) % 60)).padStart(2, '0');
    this.setHud(`DIVE BAY ${this.dives}/${GOAL} - ${this.lidOpen ? 'LID OPEN - DIVE!' : 'LID SHUT - WAIT'} - ${mins}:${secs} left`);
    this.ring.set(DIVE_X, 0.05, DIVE_Z, 2.8 + Math.sin(this.t * 4) * 0.15);
    this.ring.setColor(this.lidOpen ? 0xffd23f : 0xff4444);
    this.ring.setVisible(true);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - DIVE_X, p.z - DIVE_Z) < WORK_R) {
      inter.offer({
        id: 'dumpster-derby-dive', x: DIVE_X, y: 1, z: DIVE_Z, r: WORK_R, priority: 8, hold: HOLD_S,
        label: this.lidOpen ? `Hold to dive - lid open! +${PAY.petty} dollars` : 'Hold to dive - LID SHUT! Costs 10 seconds',
        act: () => this.dive(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.game.gfx.scene.remove(this.group);
    if (this.bayGeo) this.bayGeo.dispose();
    if (this.lidGeo) this.lidGeo.dispose();
    if (this.lampMat) this.lampMat.dispose();
    if (this.prizeMat) this.prizeMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).dumpsterDiveDerby;
  }
}
