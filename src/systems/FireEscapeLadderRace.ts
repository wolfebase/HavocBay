import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 234, CZ = 70; // pavement west of street x = 246, ground y 0
const NEAR = 300;
const LAND_Y = 3.4;
const RUNGS = 6;
const RACE_T = 120;
const RUNG_H = 0.55;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const col = new THREE.Color(hex);
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class FireEscapeLadderRace implements System {
  static anchor = { x: CX, z: CZ, r: 30 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff8c2a', size: 8 };
  private myGeos: THREE.BufferGeometry[] = [];
  private ring!: InstHandle;
  private rungOrbs!: InstBatch;
  private ladderPivot = new THREE.Group();
  private ladderAngle = 1.9; // raised at rest
  private lastAngle = 99;
  private lampMat: THREE.MeshStandardMaterial;
  private climber: CharacterModel | null = null;
  private racing = false;
  private rungs = 0;
  private timeLeft = 0;
  private penaltyT = 0;
  private cycleT = 0; // ladder drop cycle timer
  private lowered = false;

  constructor(private game: Game) {
    (game as any).fireEscapeLadderRace = this;
    this.group.name = 'fire-escape-ladder-race';
    game.gfx.scene.add(this.group);
    this.lampMat = mats.unique({ color: 0x2a1c08, emissive: 0xffb03a, emissiveIntensity: 1 });
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff8c2a, owner: this.group });
    this.rungOrbs = inst.batch('orb', RUNGS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.16, 0.16, 0.16) });
    for (let i = 0; i < RUNGS; i++) _m.makeScale(0.001, 0.001, 0.001), this.rungOrbs.setMatrixAt(i, _m);
    this.rungOrbs.instanceMatrix.needsUpdate = true;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb066;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.spawnClimber();
    game.bus.on('playerDied', () => { if (!this.disposed && this.racing) this.end(false); });
  }

  private build() {
    const steel = mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.75 });
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, rx = 0, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); g.translate(x, y, z);
      parts.push(tint(g, hex));
    };
    // Landing platform (4 m wide) on two posts, with rails.
    box(4, 0.16, 1.6, CX, LAND_Y, CZ - 0.8, 0x3a4a42);
    for (const sx of [-1.85, 1.85]) {
      box(0.16, LAND_Y, 0.16, CX + sx, LAND_Y / 2, CZ - 1.5, 0x2e3a34);
      box(0.16, LAND_Y, 0.16, CX + sx, LAND_Y / 2, CZ - 0.1, 0x2e3a34);
      box(0.09, 1, 0.09, CX + sx, LAND_Y + 0.5, CZ - 0.1, 0x4a5d52);
      box(0.09, 1, 0.09, CX + sx, LAND_Y + 0.5, CZ - 1.5, 0x4a5d52);
    }
    box(4, 0.08, 0.08, CX, LAND_Y + 1, CZ - 0.1, 0x4a5d52);
    box(4, 0.08, 0.08, CX, LAND_Y + 1, CZ - 1.5, 0x4a5d52);
    box(0.08, 0.08, 1.4, CX - 1.85, LAND_Y + 1, CZ - 0.8, 0x4a5d52);
    box(0.08, 0.08, 1.4, CX + 1.85, LAND_Y + 1, CZ - 0.8, 0x4a5d52);
    // Fire door on the back wall line, amber window.
    box(1.1, 2.2, 0.12, CX - 0.9, LAND_Y + 1.1, CZ - 1.65, 0xb8321e);
    box(0.5, 0.5, 0.06, CX - 0.9, LAND_Y + 1.6, CZ - 1.58, 0xffc27a);
    box(0.12, 0.12, 0.1, CX - 0.45, LAND_Y + 1.05, CZ - 1.56, 0x222222);
    // Hose reel: drum + wound hose, amber stripe.
    const drum = new THREE.CylinderGeometry(0.42, 0.42, 0.18, 12).toNonIndexed();
    drum.rotateZ(Math.PI / 2); drum.translate(CX + 1.15, LAND_Y + 0.42, CZ - 1.45); parts.push(tint(drum, 0x8c2f1c));
    const hose = new THREE.TorusGeometry(0.3, 0.09, 6, 12).toNonIndexed();
    hose.rotateY(Math.PI / 2); hose.translate(CX + 1.15, LAND_Y + 0.42, CZ - 1.45); parts.push(tint(hose, 0xff8c2a));
    const lampPost = new THREE.BoxGeometry(0.1, 0.5, 0.1).toNonIndexed();
    lampPost.translate(CX + 1.85, LAND_Y + 1.25, CZ - 0.1); parts.push(tint(lampPost, 0x2e3a34));
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, steel);
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Breathing landing lamp on its own unique emissive material.
    const lampGeo = new THREE.SphereGeometry(0.13, 10, 8);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX + 1.85, LAND_Y + 1.55, CZ - 0.1);
    this.group.add(lamp);
    // Moving ladder: rails + 6 rungs, hanging from the landing front edge.
    const lp: THREE.BufferGeometry[] = [];
    for (const sx of [-0.45, 0.45]) {
      const rail = new THREE.BoxGeometry(0.1, LAND_Y, 0.1).toNonIndexed();
      rail.translate(sx, -LAND_Y / 2, 0); lp.push(tint(rail, 0x4a5d52));
    }
    for (let i = 0; i < RUNGS; i++) {
      const rung = new THREE.CylinderGeometry(0.045, 0.045, 0.9, 6).toNonIndexed();
      rung.rotateZ(Math.PI / 2); rung.translate(0, -0.5 - i * RUNG_H, 0); lp.push(tint(rung, 0xffb03a));
    }
    const lgeo = mergeGeometries(lp, false); lp.forEach((g) => g.dispose());
    if (lgeo) {
      this.myGeos.push(lgeo);
      const lm = new THREE.Mesh(lgeo, steel);
      lm.castShadow = false; lm.matrixAutoUpdate = false; lm.updateMatrix();
      this.ladderPivot.add(lm);
    }
    this.ladderPivot.position.set(CX, LAND_Y, CZ - 0.1);
    this.ladderPivot.rotation.x = this.ladderAngle;
    this.group.add(this.ladderPivot);
    // PropKit dressing: neon FIRE, lamp, floodlight, sign, cones, crates.
    props.add(this.group, 'neon', { x: CX + 0.4, y: 4.4, z: CZ - 2.2, text: 'FIRE', color: 0xff8c2a });
    props.add(this.group, 'lamp', { x: CX - 2.4, z: CZ + 1.6 });
    props.add(this.group, 'floodlight', { x: CX + 2.2, z: CZ + 1.8, rotY: Math.PI });
    props.add(this.group, 'sign', { x: CX - 1.2, z: CZ + 2.4, rotY: Math.PI, text: 'FIRE ESCAPE\nLADDER RACE', color: 0xff8c2a });
    props.add(this.group, 'cones', { x: CX - 2.6, z: CZ + 0.4, rotY: Math.PI / 2 });
    props.add(this.group, 'crates', { x: CX + 2.4, z: CZ - 1.6, rotY: 0.3 });
  }

  private spawnClimber() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.3));
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    m.object.position.set(CX, 0, CZ + 0.4);
    m.object.rotation.y = Math.PI;
    m.object.visible = false;
    this.group.add(m.object);
    this.climber = m;
  }

  busy(): boolean { return this.racing; }

  private start() {
    if (this.racing || this.disposed) return;
    const p = this.game.player;
    if (p.vehicle || this.game.dead) return;
    this.racing = true; this.rungs = 0; this.timeLeft = RACE_T; this.penaltyT = 0; this.lastAngle = 99;
    this.game.bus.emit('mission', { kind: 'start', id: 'fire-escape-ladder-race', text: 'Climb 6 rungs while the ladder is down' });
    this.game.hud.toast('LOWERED CLIMB', 'Hold at the ladder - climb only while it is DOWN');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    if (this.climber) this.climber.object.visible = true;
  }

  private end(won: boolean) {
    if (!this.racing) return;
    this.racing = false;
    for (let i = 0; i < RUNGS; i++) { _m.makeScale(0.001, 0.001, 0.001); this.rungOrbs.setMatrixAt(i, _m); }
    this.rungOrbs.instanceMatrix.needsUpdate = true;
    if (this.climber) this.climber.object.visible = false;
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'fire escape ladder race' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'fire-escape-ladder-race' });
      this.game.hud.toast('TOP OF THE LADDER', `+${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'fire-escape-ladder-race' });
      this.game.hud.toast('OUT OF TIME', 'The ladder is waiting - try again');
    }
    this.setHud('');
  }

  private climbRung() {
    if (!this.racing || this.disposed || this.penaltyT > 0) return;
    if (this.lowered) {
      this.rungs++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'ladder rung' });
      this.game.hud.toast(`RUNG ${this.rungs}/${RUNGS}`, `+${PAY.petty} dollars - ladder DOWN`);
      if (this.climber) { this.climber.object.position.set(CX, this.rungs * RUNG_H, CZ + 0.4); this.climber.object.rotation.y = Math.PI; }
      if (this.rungs >= RUNGS) this.end(true);
    } else {
      this.penaltyT = 10;
      this.game.hud.toast('LADDER RAISED', '10s penalty - wait for the drop');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    // Ladder cycle: 6 s down, 1.5 s raising, 3 s up, 1.5 s lowering.
    this.cycleT += d;
    const c = this.cycleT % 12;
    let angle: number;
    if (c < 6) angle = 0;
    else if (c < 7.5) angle = 1.9 * ((c - 6) / 1.5);
    else if (c < 10.5) angle = 1.9;
    else angle = 1.9 * (1 - (c - 10.5) / 1.5);
    this.lowered = Math.abs(angle) < 0.15;
    if (angle !== this.ladderAngle) { this.ladderAngle = angle; this.ladderPivot.rotation.x = angle; }
    this.lampMat.emissiveIntensity = (this.lowered ? 1.6 : 0.7) + Math.sin(this.game.time * 2.2) * 0.4;
    if (this.racing) {
      this.timeLeft -= d;
      if (this.penaltyT > 0) this.penaltyT -= d;
      if (this.timeLeft <= 0) this.end(false);
    }
    if (this.racing && Math.abs(angle - this.lastAngle) > 0.001) {
      this.lastAngle = angle;
      for (let i = 0; i < RUNGS; i++) {
        const localY = -0.5 - i * RUNG_H;
        const y = localY * Math.cos(angle), z = localY * Math.sin(angle);
        _m.compose(_p.set(CX, LAND_Y + y, CZ - 0.1 + z), _q.identity(), _s.set(1, 1, 1));
        this.rungOrbs.setMatrixAt(i, _m);
      }
      this.rungOrbs.instanceMatrix.needsUpdate = true;
    }
    if (!this.racing) this.ring.setVisible(true);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player;
    const nearPlayer = !p.vehicle && !this.game.dead && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 16;
    if (!this.racing && nearPlayer) {
      (this.game as any).interact?.offer({ id: 'fire-escape-start', x: CX, y: 1, z: CZ, r: 4, priority: 3, label: `Start ladder race - 6 rungs - ${PAY.job} dollars`, act: () => this.start() });
    } else if (this.racing && nearPlayer && this.penaltyT <= 0) {
      (this.game as any).interact?.offer({
        id: 'fire-escape-rung', x: CX, y: 1, z: CZ, r: 4, priority: 4, hold: 1,
        label: this.lowered ? `Climb rung ${this.rungs + 1}/${RUNGS} - ladder DOWN - +${PAY.petty} dollars` : `Climb rung - ladder RAISED - 10s penalty`,
        act: () => this.climbRung(),
      });
    }
    if (this.racing) {
      this.setHud(`LADDER ${this.rungs}/${RUNGS} - ${Math.ceil(this.timeLeft)}s left - ${this.penaltyT > 0 ? `PENALTY ${Math.ceil(this.penaltyT)}s` : this.lowered ? 'LADDER DOWN - CLIMB!' : 'LADDER UP - WAIT'}`);
    } else this.setHud('');
  }

  dispose() {
    this.disposed = true;
    this.racing = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    this.ring?.remove();
    this.rungOrbs?.dispose();
    this.hud?.remove();
    delete (this.game as any).fireEscapeLadderRace;
  }
}
