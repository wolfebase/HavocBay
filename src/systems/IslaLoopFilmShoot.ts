import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

/**
 * Isla Loop Film Shoot - the loop is the director.
 * A camera head pans on a turning loop ring, so the lens only frames the actor
 * while the loop turns through him: cut on the turn, not on the call.
 * Pay PAY.petty to start a 120-second shoot, then hold a cut (1 s) at the
 * actor's ring only while the loop frames him. A turned-away cut costs 10 s;
 * 6 clean takes bank PAY.job. Set at (-500, 1830) on Isla Fortuna, front to
 * the south (+z, the Show spot). One actor, one parked car, no chase cars.
 * clearing: 40
 */
const CX = -500, CZ = 1830;
const GY = 4.1;
const NEAR = 300; // metres: beyond this update() returns at once
const NEED = 6;
const SHOOT_S = 120;
const FRAME_HALF = 0.55; // radians either side of the pan that frames the actor
const RIG_X = CX + 5, RIG_Z = CZ + 6; // camera mast / loop head
const ACT_X = CX - 2, ACT_Z = CZ + 1; // actor's mark (ring + offer)

export class IslaLoopFilmShoot implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private head = new THREE.Group();
  private gy = GY;
  private myGeos: THREE.BufferGeometry[] = [];
  private ring!: InstHandle;
  private glow = mats.unique({ color: 0x221100, emissive: 0xffaa33, emissiveIntensity: 1 });
  private actor: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8ff', size: 9 };
  private live = false;
  private timeLeft = 0;
  private takes = 0;
  private pan = 0;
  private inFrame = false;
  private cutCool = 0;
  private lastGlowState = '';
  private lastRingColor = -1;

  constructor(private game: Game) {
    (game as any).islaLoopFilmShoot = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep 4.1 */ }
    this.group.name = 'isla-loop-film-shoot';
    this.game.gfx.scene.add(this.group);
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.buildSet();
    this.buildHead();
    this.buildProps();
    this.buildActor();
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    // First window arrives shortly after a start: aim the pan just past the actor.
    this.pan = this.bearingToActor() - 1.2;
  }

  private bearingToActor(): number {
    return Math.atan2(ACT_X - RIG_X, ACT_Z - RIG_Z);
  }

  private part(hex: number, w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (rx || ry || rz) { g.rotateY(ry); g.rotateX(rx); g.rotateZ(rz); }
    g.translate(x, y, z);
    const c = new THREE.Color(hex);
    const n = g.attributes.position.count, arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g;
  }

  private merge(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return null;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.45 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    return mesh;
  }

  private buildSet() {
    // Coral set front facing +z (the Show spot), camera mast, tripod legs,
    // sandbags and a crate stack: one merged mesh, one shared material.
    const p: THREE.BufferGeometry[] = [];
    const gy = this.gy;
    // Set-front wall with stepped coral blocks and a turquoise trim strip.
    p.push(this.part(0xff6a5a, 13, 4.2, 0.5, CX, gy + 2.1, CZ + 2.6));
    p.push(this.part(0xe5533f, 13, 0.7, 0.7, CX, gy + 0.35, CZ + 2.9));
    p.push(this.part(0x2fd8ff, 13, 0.28, 0.14, CX, gy + 4.32, CZ + 2.88));
    p.push(this.part(0x2fd8ff, 13, 0.28, 0.14, CX, gy + 3.4, CZ + 2.88));
    p.push(this.part(0xff8a70, 2.2, 1.1, 0.6, CX - 4.4, gy + 4.75, CZ + 2.6));
    p.push(this.part(0xff8a70, 2.2, 1.1, 0.6, CX + 4.4, gy + 4.75, CZ + 2.6));
    p.push(this.part(0x8a5a3a, 1.1, 4.2, 1.1, CX - 6.9, gy + 2.1, CZ + 2.6));
    p.push(this.part(0x8a5a3a, 1.1, 4.2, 1.1, CX + 6.9, gy + 2.1, CZ + 2.6));
    // Camera mast + tripod legs under the turning head.
    p.push(this.part(0x2e343c, 0.35, 4.3, 0.35, RIG_X, gy + 2.15, RIG_Z));
    p.push(this.part(0x3a3f47, 0.9, 0.14, 0.9, RIG_X, gy + 4.3, RIG_Z));
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + 0.4;
      p.push(this.part(0x22262c, 0.16, 2.6, 0.16, RIG_X + Math.sin(a) * 0.8, gy + 1.25, RIG_Z + Math.cos(a) * 0.8, 0, 0, Math.sin(a) * 0.3));
    }
    // Sandbags at the mast foot and a crate stack by the front.
    p.push(this.part(0x8a6a3a, 0.55, 0.28, 0.4, RIG_X + 0.7, gy + 0.14, RIG_Z - 0.6));
    p.push(this.part(0x8a6a3a, 0.55, 0.28, 0.4, RIG_X - 0.7, gy + 0.14, RIG_Z + 0.6));
    p.push(this.part(0xb5894a, 1.1, 1.1, 1.1, CX - 8.6, gy + 0.55, CZ - 1));
    p.push(this.part(0x9a7439, 0.9, 0.9, 0.9, CX - 8.6, gy + 1.55, CZ - 1, 0, 0.3, 0));
    const mesh = this.merge(p);
    if (mesh) { mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.liveGroup.add(mesh); }
  }

  private buildHead() {
    // The moving thing: camera body + loop ring + tally lamp on one pivot.
    // The ring and tally share the one unique emissive material.
    this.head.position.set(RIG_X, this.gy + 4.5, RIG_Z);
    const h: THREE.BufferGeometry[] = [];
    h.push(this.part(0x16181c, 0.55, 0.34, 0.85, 0, 0, 0));
    const lens = new THREE.CylinderGeometry(0.13, 0.16, 0.55, 12).toNonIndexed();
    lens.rotateX(Math.PI / 2); lens.translate(0, 0, 0.65);
    const lc = new THREE.Color(0x101318);
    const n = lens.attributes.position.count, arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = lc.r; arr[i * 3 + 1] = lc.g; arr[i * 3 + 2] = lc.b; }
    lens.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    h.push(lens);
    h.push(this.part(0x23272e, 0.62, 0.42, 0.06, 0, 0.02, 1.0));
    h.push(this.part(0xff6a2a, 0.56, 0.05, 0.87, 0, 0.2, 0));
    const body = this.merge(h);
    if (body) this.head.add(body);
    const ringGeo = new THREE.TorusGeometry(1.05, 0.09, 10, 28);
    this.myGeos.push(ringGeo);
    const loop = new THREE.Mesh(ringGeo, this.glow);
    loop.position.set(0, 0, 0.55);
    this.head.add(loop);
    const tally = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.12, 0.28), this.glow);
    this.myGeos.push(tally.geometry as THREE.BufferGeometry);
    tally.position.set(0, 0.3, -0.35);
    this.head.add(tally);
    this.liveGroup.add(this.head);
  }

  private buildProps() {
    // Six PropKit props, all facing the Show spot (+z). The turquoise FILM
    // neon rides the coral set front; the stage is the back of the set.
    props.add(this.group, 'neon', { x: CX, y: this.gy + 4.6, z: CZ, rotY: 0, text: 'FILM', color: 0x2fd8ff });
    props.add(this.liveGroup, 'stage', { x: CX - 6, y: this.gy, z: CZ - 4, rotY: 0, text: 'ISLA LOOP', color: 0xff6a5a });
    props.add(this.liveGroup, 'stall', { x: CX + 8.5, y: this.gy, z: CZ - 2, rotY: -0.3, text: 'CREW', color: 0xff6a5a });
    props.add(this.liveGroup, 'lamp', { x: CX - 9, y: this.gy, z: CZ + 4, color: 0xffd23f });
    props.add(this.liveGroup, 'floodlight', { x: CX + 9.5, y: this.gy, z: CZ + 3, rotY: -0.4, color: 0x2fd8ff });
    props.add(this.liveGroup, 'cones', { x: CX - 3, y: this.gy, z: CZ + 7, rotY: 0, color: 0xff6a2a });
  }

  private buildActor() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.31));
    m.object.position.set(ACT_X, this.gy, ACT_Z);
    m.object.rotation.y = Math.atan2(RIG_X - ACT_X, RIG_Z - ACT_Z); // face the lens
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    m.object.visible = false;
    this.liveGroup.add(m.object);
    this.actor = m;
  }

  private spawnCar() {
    try {
      const v = this.game.spawnVehicle('sports', new THREE.Vector3(CX + 11, this.gy + 0.9, CZ - 5), -0.4, 0xff6a5a);
      v.driver = null;
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'Loop Cut shoot entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry fee`);
      return;
    }
    this.live = true;
    this.liveGroup.visible = true;
    if (this.actor) this.actor.object.visible = true;
    this.spawnCar();
    this.takes = 0;
    this.timeLeft = SHOOT_S;
    this.cutCool = 0;
    this.pan = this.bearingToActor() - 1.2; // the loop turns onto the actor in ~2-3 s
    this.game.bus.emit('mission', { kind: 'start', id: 'isla-loop-film-shoot', text: 'Loop Cut shoot on Isla Fortuna' });
    this.game.hud.toast('ROLLING!', 'Cut only while the loop frames the actor');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: this.game.player.position });
  }

  private onCut() {
    if (!this.live || this.cutCool > 0) return;
    this.cutCool = 1.2;
    if (!this.inFrame) {
      this.timeLeft -= 10;
      this.game.hud.toast('TURNED AWAY -10s', 'The loop was off the actor');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: this.game.player.position });
      return;
    }
    this.takes++;
    this.game.hud.toast(`CLEAN CUT ${this.takes}/${NEED}`, 'The loop framed the actor');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: this.game.player.position });
    if (this.takes >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'six clean Loop Cuts' });
      this.game.hud.toast('SIX CLEAN CUTS!', `+${PAY.job} dollars - wrap it up`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'isla-loop-film-shoot' });
      this.stop();
    }
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.liveGroup.visible = false;
    if (this.actor) this.actor.object.visible = false;
    this.removeCar();
    this.inFrame = false;
    this.lastGlowState = '';
    this.setRingColor(0xffd23f);
    this.setHud('');
  }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  busy(): boolean { return this.live; }

  private setRingColor(c: number) {
    if (c === this.lastRingColor) return;
    this.lastRingColor = c;
    this.ring.setColor(c);
  }

  private setGlow(state: string) {
    if (state === this.lastGlowState) return;
    this.lastGlowState = state;
    if (state === 'framed') { this.glow.emissive.setHex(0x3cdc5a); this.glow.emissiveIntensity = 2.2; }
    else if (state === 'off') { this.glow.emissive.setHex(0xff3344); this.glow.emissiveIntensity = 1.2; }
    else { this.glow.emissive.setHex(0xffaa33); this.glow.emissiveIntensity = 1; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    this.cutCool = Math.max(0, this.cutCool - d);
    if (this.live) {
      // The loop turns only while a shoot is live.
      this.pan += d * 0.5;
      this.head.rotation.y = this.pan;
      let diff = this.pan - this.bearingToActor();
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      this.inFrame = Math.abs(diff) < FRAME_HALF;
      this.setGlow(this.inFrame ? 'framed' : 'off');
      this.setRingColor(this.inFrame ? 0x3cdc5a : 0xff3344);
      if (this.actor) this.actor.update(d);
    } else {
      this.inFrame = false;
      this.setRingColor(0xffd23f);
    }
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.live) {
      if (onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        this.setHud('FILM CREW - Loop Cut ready');
        (this.game as any).interact?.offer({
          id: 'isla-loop-film-start', x: CX, y: this.gy + 1, z: CZ, r: 7, priority: 3,
          label: `Start the Loop Cut - ${PAY.petty} dollars entry, 6 cuts pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
      } else this.setHud('');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.game.hud.toast('WRAP!', `Only ${this.takes}/${NEED} clean cuts`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'isla-loop-film-shoot' });
      this.stop();
      return;
    }
    if (onFoot && (p.x - ACT_X) ** 2 + (p.z - ACT_Z) ** 2 < 20.25) {
      (this.game as any).interact?.offer({
        id: 'isla-loop-film-cut', x: ACT_X, y: this.gy + 1, z: ACT_Z, r: 4.5, priority: 4, hold: 1,
        label: this.inFrame ? `CUT - loop on the actor (${this.takes}/${NEED})` : `Cut blind - loop turning (${this.takes}/${NEED})`,
        act: () => this.onCut(),
      });
    }
    this.setHud(`LOOP CUT ${this.takes}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${this.inFrame ? 'IN FRAME - cut now' : 'loop turning...'}`);
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible, takes: this.takes,
      timeLeft: this.live ? Math.max(0, Math.ceil(this.timeLeft)) : 0,
      inFrame: this.inFrame, pan: +this.pan.toFixed(2),
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.removeCar();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.glow.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).islaLoopFilmShoot;
  }
}
