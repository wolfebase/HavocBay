// clearing: 24
/**
 * Crystal Beam Heist - bend the light, steal the crystal.
 * A projector fires a beam west-to-east into a crystal on a rotating rig.
 * Refraction bends the exit beam with the crystal's yaw, and only one angle
 * threads the lock eye. Rotate with A/D, read the landing shadow and the
 * chime (not the beam itself), then hold E at the rig to lock it. Flat forest
 * plot at (-660, -2170), ground y 66.4, open 19:00-23:00, 4 minutes per run.
 * Entry PAY.petty; opened lock pays PAY.heist (plus PAY.score with no alarm);
 * a wrong lock adds 40 heat.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -660, CZ = -2170, NEAR = 300;
const RUN_TIME = 240;
const EYE: readonly [number, number] = [9, 3];      // local: lock eye, east of the crystal
const SRC: readonly [number, number] = [-8, 0];      // local: projector, west of the crystal
const CRY: readonly [number, number] = [0, 0];       // local: crystal rig
const CRY_Y = 2.2;
const TOL = 0.08;             // radians of exit-beam error that still threads the eye
const HOLD_NEED = 0.6;        // seconds of holding E to lock
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _col = new THREE.Color();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();

function part(geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}
function merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  return mesh;
}
function wrap(a: number): number { return Math.atan2(Math.sin(a), Math.cos(a)); }

export class CrystalBeamHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private batch!: InstBatch;
  private crystal = new THREE.Group();
  private crystalMat = mats.unique({ color: 0x7fe8ff, roughness: 0.12, metalness: 0.15, emissive: 0x18b8d8, emissiveIntensity: 0.7 });
  private eyeMat = mats.unique({ color: 0xffd23f, roughness: 0.3, metalness: 0.6, emissive: 0xffaa00, emissiveIntensity: 0.5 });
  private exitBeam: THREE.Mesh | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private gy = 66.4;
  private active = false;
  private timeLeft = RUN_TIME;
  private angle = 0;          // crystal yaw, -0.9..0.9
  private err = 1;            // current exit-beam angular error to the eye
  private onTarget = false;
  private alarm = false;
  private holdT = 0;
  private lockCd = 0;
  private checkAcc = 0;
  private nearTier = 2;       // 2 far, 1 warm, 0 locked-on (for chime edges)
  private idleT = 0;
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 8 };

  constructor(private game: Game) {
    (game as any).crystalBeamHeist = this;
    this.group.name = 'crystal-beam-heist';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.group.position.set(CX, this.gy, CZ);
    game.gfx.scene.add(this.group);
    this.build();
    this.batch = inst.batch('orb', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.35, 0.35) });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'crystal', name: 'CRYSTAL', glyph: 'C', bg: '#0e6a8a',
      rows: () => [
        { t: 'Crystal Beam Heist', s: this.active ? `${Math.ceil(this.timeLeft)}s left - ${this.onTarget ? 'ON TARGET' : 'aim the beam'}` : this.open() ? `Open 19:00-23:00 - entry ${PAY.petty} dollars` : 'Closed - opens 19:00', c: '#35e0ff' },
        { t: 'Bend the beam', s: `${PAY.petty} dollars entry`, act: () => this.tryStart(true) },
      ],
    });
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 && h < 23; }
  busy(): boolean { return this.active; }
  /** Exit-beam direction angle (atan2(x, z)) for a crystal yaw. Refraction: bends past the incident +x beam. */
  private exitAng(angle: number): number { return 1.0 + 1.15 * angle; }
  private eyeAng(): number { return Math.atan2(EYE[0] - CRY[0], EYE[1] - CRY[1]); }

  private build() {
    const pad = merged([
      part(new THREE.CylinderGeometry(13, 14, 0.22, 24), 0, 0.11, 0),
      part(new THREE.BoxGeometry(20, 0.12, 0.16), 0, 0.18, 4.2),
    ], mats.std({ color: 0x4a5a3a, roughness: 1 }));
    if (pad) this.group.add(pad);
    // Steel rig: projector west, crystal pedestal centre, eye frame east.
    const steel: THREE.BufferGeometry[] = [
      part(new THREE.CylinderGeometry(0.5, 0.65, 0.18, 10), SRC[0], 0.2, SRC[1]),
      part(new THREE.BoxGeometry(1.4, 1.6, 1.4), SRC[0], 1.1, SRC[1]),
      part(new THREE.CylinderGeometry(0.28, 0.34, 0.5, 8), SRC[0] + 0.8, 2.0, SRC[1]),
      part(new THREE.CylinderGeometry(0.7, 0.9, 0.2, 12), CRY[0], 0.2, CRY[1]),
      part(new THREE.CylinderGeometry(0.14, 0.2, CRY_Y, 8), CRY[0], CRY_Y / 2, CRY[1]),
      part(new THREE.BoxGeometry(1.2, 0.16, 1.2), CRY[0], CRY_Y + 0.08, CRY[1]),
      part(new THREE.CylinderGeometry(0.45, 0.6, 0.2, 10), EYE[0], 0.22, EYE[1]),
      part(new THREE.BoxGeometry(0.14, 3.2, 0.14), EYE[0] - 0.8, 1.8, EYE[1] - 0.8),
      part(new THREE.BoxGeometry(0.14, 3.2, 0.14), EYE[0] + 0.8, 1.8, EYE[1] - 0.8),
      part(new THREE.BoxGeometry(0.14, 3.2, 0.14), EYE[0] - 0.8, 1.8, EYE[1] + 0.8),
      part(new THREE.BoxGeometry(0.14, 3.2, 0.14), EYE[0] + 0.8, 1.8, EYE[1] + 0.8),
      part(new THREE.BoxGeometry(2.0, 0.14, 2.0), EYE[0], 3.45, EYE[1]),
    ];
    const frame = merged(steel, mats.std({ color: 0x3d4a55, roughness: 0.45, metalness: 0.75 }));
    if (frame) this.group.add(frame);
    // The lock eye: a small glowing crystal set in the frame.
    const eye = new THREE.Mesh(new THREE.OctahedronGeometry(0.42), this.eyeMat);
    eye.position.set(EYE[0], CRY_Y, EYE[1]); eye.castShadow = false;
    this.group.add(eye);
    // The rotating crystal: octahedron on a short spindle, yawed by A/D.
    const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.85), this.crystalMat);
    gem.scale.set(1, 1.45, 1); gem.castShadow = false;
    this.crystal.position.set(CRY[0], CRY_Y + 0.35, CRY[1]);
    this.crystal.add(gem);
    this.group.add(this.crystal);
    // Incoming beam: fixed, projector to crystal.
    const inBeam = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 1), mats.basic({ color: 0x35e0ff, transparent: true, opacity: 0.8 }));
    inBeam.castShadow = false; inBeam.frustumCulled = false;
    inBeam.position.set((SRC[0] + CRY[0]) / 2, CRY_Y + 0.35, (SRC[1] + CRY[1]) / 2);
    inBeam.scale.set(1, 1, Math.hypot(CRY[0] - SRC[0], CRY[1] - SRC[1]));
    inBeam.lookAt(CRY[0], CRY_Y + 0.35, CRY[1]); inBeam.rotateY(Math.PI / 2);
    this.group.add(inBeam);
    // Exit beam: re-posed every frame from the crystal along the refracted direction.
    this.exitBeam = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 1), mats.basic({ color: 0x7fe8ff, transparent: true, opacity: 0.85 }));
    this.exitBeam.castShadow = false; this.exitBeam.frustumCulled = false;
    this.group.add(this.exitBeam);
    props.add(this.group, 'stall', { x: -13, z: -11, rotY: 0.6, text: 'CRYSTAL', color: 0x18b8d8 });
    props.add(this.group, 'lamp', { x: -14, z: 9 });
    props.add(this.group, 'floodlight', { x: 13, z: -11, rotY: -0.5 });
    props.add(this.group, 'neon', { x: -2, y: 4.4, z: -13.5, text: 'CRYSTAL', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: 12, z: 11, rotY: 0.4, color: 0x18b8d8 });
    props.add(this.group, 'barrels', { x: -11, z: 13, rotY: 0.3, color: 0x18b8d8 });
  }

  start() { this.tryStart(false); }
  private tryStart(chargeIt: boolean) {
    if (this.active || this.disposed) return;
    if (chargeIt) {
      if (!this.open()) { this.game.hud.toast('CRYSTAL HEIST CLOSED', 'Opens 19:00 - the vault lights go dark'); return; }
      if (!charge(this.game, PAY.petty, 'crystal beam heist')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    }
    this.active = true; this.timeLeft = RUN_TIME;
    this.angle = -0.6; this.holdT = 0; this.lockCd = 0; this.alarm = false; this.nearTier = 2;
    this.game.bus.emit('mission', { kind: 'start', id: 'crystal-beam-heist', text: 'Rotate the crystal - hold E at the rig to lock the beam' });
    this.game.hud.toast('BEAM LIVE!', 'A/D turns the crystal - the eye only opens on one angle');
    this.chime(0.45);
  }
  stop() {
    if (!this.active) return;
    this.active = false; this.holdT = 0; this.setHud('');
  }
  private finish(won: boolean) {
    if (!this.active) return;
    this.active = false;
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'crystal beam heist' });
      this.game.hud.toast('LOCK OPEN!', `+${PAY.heist} dollars - the crystal is yours`);
      if (!this.alarm) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'crystal beam heist, no alarm' });
        this.game.hud.toast('NO ALARM!', `+${PAY.score} dollars bonus - nobody saw a thing`);
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'crystal-beam-heist' });
    } else {
      this.game.hud.toast('THE BEAM COOLS', 'The vault seals again for the night');
      this.game.bus.emit('mission', { kind: 'fail', id: 'crystal-beam-heist' });
    }
    this.setHud('');
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private chime(vol: number) {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: vol, position: _p.set(CX, this.gy + 2, CZ) }); } catch { /* audio optional */ }
  }
  /** Landing shadow point: where the exit beam meets a 13 m circle around the crystal. */
  private landing(out: THREE.Vector3) {
    const a = this.exitAng(this.angle);
    out.set(CRY[0] + Math.sin(a) * 13, 0.25, CRY[1] + Math.cos(a) * 13);
    return out;
  }
  private poseBeam() {
    if (!this.exitBeam) return;
    this.crystal.rotation.y = this.angle;
    this.crystalMat.emissiveIntensity = this.active ? 0.9 + Math.sin(this.game.time * 6) * 0.25 : 0.6;
    const a = this.exitAng(this.angle);
    const len = 13;
    _a.set(CRY[0], CRY_Y + 0.35, CRY[1]);
    _b.set(CRY[0] + Math.sin(a) * len, CRY_Y + 0.35, CRY[1] + Math.cos(a) * len);
    this.exitBeam.position.copy(_a).lerp(_b, 0.5);
    this.exitBeam.scale.set(1, 1, len);
    this.exitBeam.lookAt(_b); this.exitBeam.rotateY(Math.PI / 2);
    (this.exitBeam.material as THREE.MeshBasicMaterial).color.setHex(this.onTarget ? 0x3cdc5a : 0x7fe8ff);
  }
  private checkAngle() {
    this.err = Math.abs(wrap(this.exitAng(this.angle) - this.eyeAng()));
    this.onTarget = this.err < TOL;
    const tier = this.err < TOL ? 0 : this.err < 0.18 ? 1 : 2;
    if (this.active && tier < this.nearTier) this.chime(tier === 0 ? 0.7 : 0.45);
    this.nearTier = tier;
    // 4 markers, owner-local space: source, crystal spark, ground shadow, eye.
    _m.compose(_p.set(SRC[0], CRY_Y + 0.35, SRC[1]), _q.identity(), _s.set(1, 1, 1));
    this.batch.setMatrixAt(0, _m); this.batch.setColorAt(0, _col.setHex(0x35e0ff));
    _m.compose(_p.set(CRY[0], CRY_Y + 1.6, CRY[1]), _q.identity(), _s.set(1, 1, 1));
    this.batch.setMatrixAt(1, _m); this.batch.setColorAt(1, _col.setHex(this.onTarget ? 0x3cdc5a : 0x7fe8ff));
    this.landing(_a);
    _m.compose(_p.set(_a.x, _a.y, _a.z), _q.identity(), _s.set(1.6, 1.6, 1.6));
    this.batch.setMatrixAt(2, _m); this.batch.setColorAt(2, _col.setHex(this.onTarget ? 0x3cdc5a : 0xffb02e));
    _m.compose(_p.set(EYE[0], CRY_Y, EYE[1]), _q.identity(), _s.set(this.onTarget ? 1.8 : 1, this.onTarget ? 1.8 : 1, this.onTarget ? 1.8 : 1));
    this.batch.setMatrixAt(3, _m); this.batch.setColorAt(3, _col.setHex(this.onTarget ? 0x3cdc5a : 0xffd23f));
    this.eyeMat.emissiveIntensity = this.onTarget ? 1.6 + Math.sin(this.game.time * 10) * 0.5 : 0.45;
  }
  private lockTry() {
    if (this.lockCd > 0) return;
    if (this.onTarget) { this.finish(true); return; }
    this.lockCd = 1.5; this.alarm = true; this.angle += 0.06 * (Math.random() < 0.5 ? -1 : 1);
    this.angle = Math.max(-0.9, Math.min(0.9, this.angle));
    try { this.game.wanted?.addHeat(40); } catch { /* wanted optional */ }
    this.game.hud.toast('WRONG ANGLE!', 'Alarm raised - +40 heat, try again');
    this.chime(0.7);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const inp = this.game.input;
    const p = this.game.player.position;
    const atRig = (p.x - (CX + CRY[0])) ** 2 + (p.z - (CZ + CRY[1])) ** 2 < 36;   // 6 m of the crystal
    const inPlay = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 2025;
    if (this.active && !this.game.player.vehicle && !this.game.dead && inPlay) {
      const ax = inp ? inp.axis('KeyA', 'KeyD') : 0;
      if (ax) this.angle = Math.max(-0.9, Math.min(0.9, this.angle + ax * 0.85 * d));
      if (atRig && inp?.down('KeyE')) {
        this.holdT += d;
        if (this.holdT >= HOLD_NEED) { this.holdT = 0; this.lockTry(); }
      } else this.holdT = 0;
    } else this.holdT = 0;
    if (this.lockCd > 0) this.lockCd -= d;
    if (!this.active) {
      this.idleT += d;
      this.angle = Math.sin(this.idleT * 0.35) * 0.55;   // idle demo sweep, beam stays visible
    }
    this.poseBeam();
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.checkAngle(); }   // 10 Hz angle check
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) this.finish(false);
    }
    // Entry offer at the stall; during a run, a hold-E offer at the rig (phone hold feeds KeyE).
    if (!this.game.dead && !this.game.player.vehicle) {
      if (!this.active && this.open() && (p.x - (CX - 13)) ** 2 + (p.z - (CZ - 11)) ** 2 < 42) {
        (this.game as any).interact?.offer({
          id: 'crystal-beam-start', x: CX - 13, y: this.gy + 1, z: CZ - 11, r: 6.5, priority: 3,
          label: `Bend the beam - ${PAY.petty} dollars entry`,
          act: () => this.tryStart(true),
        });
      } else if (this.active && atRig) {
        (this.game as any).interact?.offer({
          id: 'crystal-beam-lock', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 5,
          label: this.onTarget ? 'Hold to lock the beam - the eye is lit!' : 'Hold to lock the beam',
          act: () => { /* polled from input.down('KeyE') */ },
        });
      }
    }
    if (this.open() || this.active) this.game.frameBlips.push(this.blip);
    if (this.active) {
      const secs = Math.max(0, Math.ceil(this.timeLeft));
      const clock = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
      const hint = this.err < TOL ? 'ON TARGET - hold E to lock!' : this.err < 0.18 ? 'Warm - the shadow is near the eye' : this.err < 0.45 ? 'Cold - keep turning' : 'Dark - the beam is lost';
      this.setHud(`CRYSTAL ${hint} - ${clock} left${this.alarm ? ' - ALARM!' : ''}`);
    } else this.setHud('');
  }

  debug() {
    return { active: this.active, visible: this.group.visible, angle: +this.angle.toFixed(3), err: +this.err.toFixed(3), onTarget: this.onTarget, alarm: this.alarm, timeLeft: Math.max(0, Math.round(this.timeLeft)), open: this.open(), x: CX, z: CZ };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.batch?.dispose();
    this.crystalMat.dispose();
    this.eyeMat.dispose();
    if (this.exitBeam) this.exitBeam.geometry.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && !(m.geometry.userData as any).shared) m.geometry.dispose(); });
    delete (this.game as any).crystalBeamHeist;
  }
}
