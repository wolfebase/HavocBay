import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

// Slingshot Sprint - the swing is the shot.
// The fun is: a shot only flies while the pouch swings, so you let it go on the
// swing and never from rest. Release at a turning point and you lose 10 seconds;
// six clean releases on the swing bank the sprint.
// Front at 200, 71 (pavement north of street z = 82, ground y 0).
const CX = 200, CZ = 71;
const FX = 200, FZ = 69; // fork / pouch pivot frame
const RUN_S = 150, NEED = 6, REST_COST = 10;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class SlingshotSprint implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private pouch = new THREE.Group();
  private stone!: THREE.Mesh;
  private lampMat: THREE.MeshStandardMaterial;
  private disc!: InstBatch;
  private restRing!: InstHandle;
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff3b6b', size: 9 };
  private disposed = false;
  private active = false;
  private clean = 0;
  private rests = 0;
  private timeLeft = RUN_S;
  private phase = 0;
  private swinging = false;
  private stoneT = -1; // >=0: stone flight progress 0..1
  private stoneFrom = new THREE.Vector3();
  private stoneTo = new THREE.Vector3();
  private wins = 0;

  constructor(private game: Game) {
    (game as any).slingshotSprint = this;
    this.group.name = 'slingshot-sprint';
    this.game.gfx.scene.add(this.group);
    this.runGroup.name = 'slingshot-run-only';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.lampMat = mats.unique({ color: 0xfff2d0, emissive: 0xffe9b0, emissiveIntensity: 1 });
    this.build();
    this.restRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff3b6b, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private build() {
    // At rest: only the warm-white SLING sign (below) and the 3 m ring.
    props.add(this.group, 'sign', { x: CX, z: CZ + 1, rotY: 0, text: 'SLING', color: 0xfff2d0 });
    // Run-only front: muted stall + desk, neon, lamp, floodlight, crates (6 props).
    props.add(this.runGroup, 'stall', { x: CX - 4, z: CZ + 1, rotY: 0, text: 'SLING', color: 0x35e0ff });
    props.add(this.runGroup, 'desk', { x: CX + 4, z: CZ + 1, rotY: 0, text: 'SLING' });
    props.add(this.runGroup, 'neon', { x: FX, y: 4.4, z: FZ - 1.2, text: 'SLING', color: 0xff3b6b });
    props.add(this.runGroup, 'lamp', { x: CX - 8, z: FZ - 1 });
    props.add(this.runGroup, 'floodlight', { x: CX + 8, z: FZ - 1, rotY: Math.PI });
    props.add(this.runGroup, 'crates', { x: CX + 8, z: CZ + 2, rotY: -0.2 });
    this.buildFork();
    // One target disc on a SharedInst batch; it steps east per clean release.
    this.disc = inst.batch('disc', 1, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(1.2, 1, 1.2) });
    this.placeDisc(0);
  }

  private buildFork() {
    const wood: THREE.BufferGeometry[] = [], dark: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.rotateY(ry); g.translate(x, y, z); return g;
    };
    for (const s of [-1, 1]) {
      wood.push(box(0.35, 3.4, 0.35, FX + s * 1.5, 1.7, FZ));
      wood.push(box(0.25, 0.25, 0.25, FX + s * 1.5, 0.12, FZ + 0.4));
    }
    wood.push(box(3.4, 0.3, 0.3, FX, 3.35, FZ)); // crossbar
    // Fork arms from the crossbar centre.
    for (const s of [-1, 1]) {
      const arm = new THREE.CylinderGeometry(0.08, 0.12, 1.0, 8).toNonIndexed();
      arm.rotateZ(s * 0.6); arm.translate(FX + s * 0.28, 3.85, FZ); wood.push(arm);
    }
    // Pouch rail: low bar the pouch swings above.
    dark.push(box(6, 0.12, 0.12, FX, 0.85, FZ + 0.9));
    dark.push(box(0.12, 0.85, 0.12, FX - 2.9, 0.42, FZ + 0.9));
    dark.push(box(0.12, 0.85, 0.12, FX + 2.9, 0.42, FZ + 0.9));
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const g = mergeGeometries(parts, false); parts.forEach((p) => p.dispose());
      if (!g) return; this.myGeos.push(g);
      const mesh = new THREE.Mesh(g, mat);
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    };
    mk(wood, mats.look('wood'));
    mk(dark, mats.std({ color: 0x3a3f46, roughness: 0.5, metalness: 0.6 }));
    // Pouch pivot at the fork; bands + pouch + a stall-lamp ball share the one unique emissive material.
    this.pouch.position.set(FX, 3.9, FZ);
    const bands: THREE.BufferGeometry[] = [];
    for (const s of [-1, 1]) {
      const b = new THREE.BoxGeometry(0.06, 1.9, 0.06).toNonIndexed();
      b.rotateZ(s * 0.16); b.translate(s * 0.35, -0.95, 0); bands.push(b);
    }
    const bg = mergeGeometries(bands, false); bands.forEach((p) => p.dispose());
    if (bg) { this.myGeos.push(bg); const m = new THREE.Mesh(bg, mats.std({ color: 0x7a5230, roughness: 0.85 })); m.castShadow = false; this.pouch.add(m); }
    const pouchGeo = new THREE.BoxGeometry(0.55, 0.28, 0.3).toNonIndexed();
    this.myGeos.push(pouchGeo);
    const pouchMesh = new THREE.Mesh(pouchGeo, this.lampMat);
    pouchMesh.position.set(0, -1.95, 0); pouchMesh.castShadow = false;
    this.pouch.add(pouchMesh);
    this.stone = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), this.lampMat);
    this.myGeos.push(this.stone.geometry);
    this.stone.position.set(0, -2.15, 0); this.stone.visible = false; this.stone.castShadow = false;
    this.runGroup.add(this.pouch);
    const lampGeo = new THREE.SphereGeometry(0.14, 10, 8).toNonIndexed(); this.myGeos.push(lampGeo);
    const lampBall = new THREE.Mesh(lampGeo, this.lampMat);
    lampBall.position.set(CX - 8, 2.6, FZ - 1); lampBall.castShadow = false;
    this.runGroup.add(lampBall);
  }

  private placeDisc(step: number) {
    _m.makeTranslation(CX - 2.5 + step * 1.4, 0.06, CZ + 3);
    this.disc.setMatrixAt(0, _m);
    this.disc.setColorAt(0, _c.setHex(step >= NEED ? 0x3cdc5a : 0x35e0ff));
  }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'slingshot sprint entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return;
    }
    this.active = true; this.clean = 0; this.rests = 0; this.timeLeft = RUN_S;
    this.phase = 0; this.swinging = false; this.stoneT = -1; this.stone.visible = false;
    this.runGroup.visible = true;
    this.restRing.setVisible(false);
    this.placeDisc(0);
    this.game.bus.emit('mission', { kind: 'start', id: 'slingshot-sprint', text: 'Swing Release - 6 clean releases' });
    this.game.hud.toast('SWING RELEASE', `Release only while the pouch swings - ${PAY.petty} dollars in, ${PAY.job} dollars for 6 clean`);
  }

  private release() {
    if (!this.active) return;
    if (this.swinging) {
      this.clean++;
      this.stoneT = 0;
      const th = Math.sin(this.phase) * 0.62;
      this.stoneFrom.set(FX + Math.sin(th) * 1.95, 3.9 - Math.cos(th) * 1.95, FZ);
      this.stoneTo.set(CX - 2.5 + (this.clean - 1) * 1.4, 0.2, CZ + 3);
      this.stone.visible = true;
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(FX, 1, FZ) });
      if (this.clean >= NEED) { this.finish(); return; }
      this.game.hud.toast('CLEAN RELEASE', `${this.clean}/${NEED} clean`);
    } else {
      this.rests++;
      this.timeLeft = Math.max(0, this.timeLeft - REST_COST);
      this.game.hud.toast('AT REST!', `No swing -${REST_COST} seconds`);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(FX, 1, FZ) });
      if (this.timeLeft <= 0) this.stop(false);
    }
  }

  private finish() {
    this.wins++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'swing release sprint' });
    this.game.hud.toast('SPRINT BANKED!', `6 clean releases - +${PAY.job} dollars`);
    this.stop(true);
  }

  stop(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.restRing.setVisible(true);
    this.stoneT = -1; this.stone.visible = false;
    this.lampMat.emissiveIntensity = 0.6;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'slingshot-sprint', text: ok ? 'Swing Release complete' : 'Swing Release over' });
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > 300 * 300) { this.group.visible = false; return; }
    this.group.visible = true;
    if (this.disposed) return;
    const p = this.game.player.position;
    const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144;

    if (!this.active) {
      this.setHud(near ? `SWING RELEASE - ${PAY.petty} dollars in, 6 clean releases pay ${PAY.job} dollars` : '');
      if (!this.game.dead && near) {
        (this.game as any).interact?.offer({
          id: 'slingshot-start', x: CX, y: 1, z: CZ, r: 12, priority: 4,
          label: `Start Swing Release - 150 seconds, ${PAY.petty} dollars in`,
          act: () => this.start(),
        });
      }
      this.blip.x = CX; this.blip.z = CZ;
      this.game.frameBlips.push(this.blip);
      return;
    }

    this.phase += d * 2.6;
    const speed = Math.abs(Math.cos(this.phase));
    this.swinging = speed > 0.35;
    this.pouch.rotation.z = Math.sin(this.phase) * 0.62;
    this.lampMat.emissiveIntensity = this.swinging ? 1.5 + speed * 0.7 : 0.35;
    if (this.stoneT >= 0) {
      this.stoneT += d / 0.35;
      if (this.stoneT >= 1) {
        this.stoneT = -1; this.stone.visible = false;
        this.placeDisc(this.clean);
        if (this.active) (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(FX, 1, FZ) });
      } else {
        const t = this.stoneT;
        this.stone.position.set(
          this.stoneFrom.x + (this.stoneTo.x - this.stoneFrom.x) * t,
          this.stoneFrom.y + (this.stoneTo.y - this.stoneFrom.y) * t + Math.sin(t * Math.PI) * 1.6,
          this.stoneFrom.z + (this.stoneTo.z - this.stoneFrom.z) * t);
      }
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', `${this.clean}/${NEED} clean releases`); this.stop(false); return; }
    const secs = Math.ceil(this.timeLeft);
    this.setHud(`${this.swinging ? 'SWINGING - RELEASE NOW' : 'POUCH AT REST...'}  ${this.clean}/${NEED} clean - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`);
    if (!this.game.dead && near) {
      (this.game as any).interact?.offer({
        id: 'slingshot-release', x: CX, y: 1, z: CZ, r: 12, priority: 6,
        label: this.swinging ? `Release - on the swing! ${this.clean}/${NEED}` : `Release - pouch at rest (${REST_COST} s penalty)`,
        act: () => this.release(),
      });
    }
    this.blip.x = CX; this.blip.z = CZ;
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, swinging: this.swinging, clean: this.clean, rests: this.rests, timeLeft: Math.round(this.timeLeft), wins: this.wins };
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.disc?.dispose();
    this.restRing?.remove();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).slingshotSprint;
  }
}
