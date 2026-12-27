import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

// The fun is: the board is a raft - the swimmer only climbs aboard while the
// board tips toward him, so you tip the board, not the rope. Pavement east of
// street x = 492 at 504, 180, ground y 0, flat. Board rolls side to side;
// tap only in the tipping window or the flat tip costs 10 seconds.
const CX = 504, CZ = 180;
const NEAR = 300;
const SWIM_X = 504, SWIM_Z = 182.6; // swimmer waits at the +z end of the board
const GUARD_X = 501.8, GUARD_Z = 177.6;
const CAR_X = 502.6, CAR_Z = 169.5; // kerb bay on the pavement, off the lanes
const SAND = 0xd9b98a, CORAL = 0xff6a5a, TURQ = 0x2fd8c8, DARK = 0x2b3438;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class SunsetEastLifeguardBoard implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private live = new THREE.Group();
  private ring!: ReturnType<typeof inst.add>;
  private boardPivot = new THREE.Group();
  private boardGeo: THREE.BufferGeometry | null = null;
  private swimmer: CharacterModel | null = null;
  private guard: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8c8', size: 9, job: true };
  private disposed = false;
  private active = false;
  private remain = 0;
  private nextAuto = 0;
  private phase = 0;
  private roll = 0;
  private tipping = false; // refreshed at 10 Hz only while live
  private checkAcc = 0;
  private tips = 0;
  private paid = false;
  private climbT = -1; // >=0 while a swimmer is climbing aboard
  private restT = 0; // pause on the board after a clean tip

  constructor(private game: Game) {
    (game as any).sunsetEastLifeguardBoard = this;
    this.group.name = 'sunset-east-lifeguard-board';
    this.live.name = 'sunset-east-lifeguard-board-live';
    this.group.add(this.live);
    this.game.gfx.scene.add(this.group);
    this.nextAuto = this.game.time + 20;

    // At rest only the BOARD sign and one ring of at most 3 m (plus the board itself).
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'BOARD', color: TURQ });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: CORAL, owner: this.group });

    this.buildBoard();

    // Live-only dressing, all on the pavement east of the kerb.
    props.add(this.live, 'lamp', { x: 506.5, z: 176.5, color: SAND });
    props.add(this.live, 'floodlight', { x: 500.6, z: 183.5, rotY: Math.PI / 2, color: TURQ });
    props.add(this.live, 'cones', { x: 506.8, z: 183.8, rotY: -Math.PI / 2, color: CORAL });

    this.swimmer = new CharacterModel(MODELS.woman);
    this.swimmer.applyLook(randomLook('beach', true, () => 0.31));
    this.swimmer.object.position.set(SWIM_X, 0, SWIM_Z);
    this.swimmer.object.rotation.y = Math.PI;
    this.swimmer.whenReady.then(() => { if (!this.disposed) this.swimmer?.play('idle', 0); }).catch(() => {});
    this.live.add(this.swimmer.object);

    this.guard = new CharacterModel(MODELS.man);
    this.guard.applyLook(randomLook('worker', false, () => 0.47));
    this.guard.object.position.set(GUARD_X, 0, GUARD_Z);
    this.guard.object.rotation.y = Math.PI / 2;
    this.guard.whenReady.then(() => { if (!this.disposed) this.guard?.play('idle', 0); }).catch(() => {});
    this.live.add(this.guard.object);
    this.live.visible = false;

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildBoard() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => { parts.push(tint(g.toNonIndexed(), hex)); };
    // Board built at the pivot origin, long axis along z, centre 0.32 m up.
    push(new THREE.BoxGeometry(1.05, 0.16, 2.7).translate(0, 0.32, 0), CORAL); // deck
    push(new THREE.BoxGeometry(1.12, 0.1, 2.78).translate(0, 0.22, 0), TURQ); // hull trim
    push(new THREE.BoxGeometry(0.12, 0.34, 2.7).translate(-0.5, 0.5, 0), SAND); // side rail
    push(new THREE.BoxGeometry(0.12, 0.34, 2.7).translate(0.5, 0.5, 0), SAND);
    push(new THREE.BoxGeometry(0.5, 0.08, 0.5).translate(0, 0.44, 1.15), DARK); // swimmer pad
    push(new THREE.BoxGeometry(1.05, 0.07, 0.22).translate(0, 0.42, -1.2), TURQ); // nose stripe
    push(new THREE.CylinderGeometry(0.06, 0.06, 1.05, 8).rotateZ(Math.PI / 2).translate(0, 0.68, 0.6), DARK); // grab bar
    push(new THREE.BoxGeometry(0.08, 0.22, 0.08).translate(-0.4, 0.55, 0.6), DARK);
    push(new THREE.BoxGeometry(0.08, 0.22, 0.08).translate(0.4, 0.55, 0.6), DARK);
    push(new THREE.BoxGeometry(0.16, 0.14, 0.3).translate(0, 0.12, -0.9), DARK); // fin
    push(new THREE.BoxGeometry(0.16, 0.14, 0.3).translate(0, 0.12, 0.9), DARK);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.boardGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.2 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.boardPivot.position.set(CX, 0, CZ);
    this.boardPivot.add(mesh);
    this.group.add(this.boardPivot);
  }

  busy() { return this.active; }

  start() {
    if (this.disposed || this.active) return;
    this.active = true;
    this.remain = 60 + Math.random() * 30;
    this.phase = 0; this.roll = 0; this.tipping = false; this.checkAcc = 0;
    this.tips = 0; this.paid = false; this.climbT = -1; this.restT = 0;
    this.live.visible = true;
    if (this.swimmer) { this.swimmer.object.position.set(SWIM_X, 0, SWIM_Z); this.swimmer.object.rotation.y = Math.PI; }
    if (this.guard) { this.guard.object.position.set(GUARD_X, 0, GUARD_Z); this.guard.object.rotation.y = Math.PI / 2; }
    // Parked real car at the kerb (pavement, off the driving lanes).
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CAR_X, 0.9, CAR_Z), 0, 0xff6a5a);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
    this.game.hud.toast('RESCUE RUN!', 'Tip the board toward the swimmer - only then does he climb on');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.end(); }
  cancel() { this.end(); }
  abort() { this.end(); }

  private end() {
    if (!this.active) return;
    this.active = false;
    this.live.visible = false;
    this.boardPivot.rotation.x = 0;
    this.removeCar();
    this.nextAuto = this.game.time + 360; // every 6 real minutes
    this.setHud('');
  }

  private removeCar() {
    const c = this.car;
    this.car = null;
    if (c && !c.destroyed && this.game.player.vehicle !== c) {
      try { this.game.removeVehicle(c); } catch { /* already gone */ }
    }
  }

  private tip() {
    if (!this.active) return;
    if (this.climbT >= 0) return; // one climb at a time
    if (this.tipping) {
      this.tips++;
      this.climbT = 0;
      this.game.hud.toast(`CLEAN TIP ${Math.min(6, this.tips)}/6`, 'He is aboard - tip again in the window');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.tips >= 6 && !this.paid) {
        this.paid = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'lifeguard board rescue' });
        this.game.hud.toast('RESCUE DONE!', `6 clean tips - +${PAY.job} dollars`);
      }
    } else {
      this.remain = Math.max(0, this.remain - 10);
      this.game.hud.toast('FLAT TIP!', 'The board was not rolling toward him - 10 seconds gone');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    }
    if (this.remain <= 0) this.end();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;

    if (!this.active) {
      this.boardPivot.rotation.x = 0;
      if (this.game.time >= this.nextAuto) {
        const h = this.game.gfx.timeOfDay;
        if (h >= 9 && h < 19) this.start();
        else this.nextAuto = this.game.time + 30;
      }
      this.setHud('');
      return;
    }

    this.remain -= d;
    if (this.remain <= 0) { this.end(); return; }

    // Board rolls toward the swimmer (+z end down) and back, every frame.
    this.phase += d * 1.7;
    this.roll = Math.sin(this.phase) * 0.38;
    this.boardPivot.rotation.x = this.roll;

    // 10 Hz tip check only while live: a tip counts only in the tipping window.
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      this.tipping = this.roll > 0.18;
    }

    // Swimmer climbs onto the board on a clean tip, rests, then resets.
    if (this.climbT >= 0 && this.swimmer) {
      this.climbT += d;
      const k = Math.min(1, this.climbT / 0.8);
      this.swimmer.object.position.set(SWIM_X, k * 0.55, SWIM_Z + (1.05 - SWIM_Z + CZ) * k);
      this.swimmer.object.rotation.y = Math.PI;
      if (k >= 1) { this.climbT = -1; this.restT = 1.2; }
    } else if (this.restT > 0) {
      this.restT -= d;
      if (this.restT <= 0 && this.swimmer) {
        this.swimmer.object.position.set(SWIM_X, 0, SWIM_Z);
        this.swimmer.object.rotation.y = Math.PI;
      }
    }

    if (this.swimmer && dx * dx + dz * dz < 120 * 120) this.swimmer.update(d);
    if (this.guard && dx * dx + dz * dz < 120 * 120) this.guard.update(d);

    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const pNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 3600;
    this.setHud(pNear ? `RESCUE ${Math.min(6, this.tips)}/6 - ${Math.ceil(this.remain)}s - tip only when rolling toward him` : '');

    if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'sunset-east-board-tip', x: CX, y: 1, z: CZ, r: 6, priority: 5,
        label: this.tipping ? `Tip the board ${Math.min(6, this.tips + 1)}/6 - he climbs on` : 'Tip the board - wait for the roll',
        act: () => this.tip(),
      });
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, tips: this.tips, remain: Math.max(0, Math.ceil(this.remain)), tipping: this.tipping, roll: Math.round(this.roll * 100) / 100 };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeCar();
    this.game.gfx.scene.remove(this.group);
    this.boardGeo?.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).sunsetEastLifeguardBoard;
  }
}
