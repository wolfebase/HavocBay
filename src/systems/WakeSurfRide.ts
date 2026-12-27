import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { SEA_Y } from '../entities/Boat';

const CX = -200, CZ = 626; // start / first gate, open water south of the shore line
const NEAR = 300;
const RIDE_TIME = 240;
const GATE_Z: number[] = [626, 651, 676, 701, 726];
const GATE_X: number[] = [-200, -190, -200, -210, -200];
const START_X = CX;

export class WakeSurfRide implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private boat!: THREE.Group;
  private board!: THREE.Mesh;
  private boardRider!: THREE.Mesh;
  private hoops: InstHandle[] = [];
  private startRing!: InstHandle;
  private wakeRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#38e0ff', size: 10 };
  private geos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastGateHud = '';

  private riding = false;
  private timeLeft = 0;
  private gateIdx = 0;
  private gateTimer = 0; // seconds since last gate (or ride start)
  private wakeStrong = 0; // seconds of strong wake left after a gate
  private fadeT = 0; // seconds spent in faded wake
  private wipes = 0;
  private gatePassed = false;
  private progress = 0; // metres ridden along the course (z - CZ)
  private speed = 4.2;
  private lateral = 0; // sideways drift while faded
  private swimT = 0;
  private swimmer: CharacterModel[] = [];
  private swimX = 0; private swimZ = 0; private swimDir = 1; private swimPause = 0; private bumpCd = 0; private swimIdx = 0;
  private wakeAcc = 0;
  private hourAcc = 0;

  constructor(private game: Game) {
    (game as any).wakeSurfRide = this;
    this.group.name = 'wake-surf-ride';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.startRing = inst.add('ring', { x: CX, y: SEA_Y + 0.12, z: CZ, scale: 3, color: 0x38e0ff, owner: this.group });
    this.wakeRing = inst.add('ringThin', { x: CX, y: SEA_Y + 0.12, z: CZ, scale: 6, color: 0x7df3ff, owner: this.group });
    for (let i = 0; i < GATE_Z.length; i++) {
      this.hoops.push(inst.add('hoop', { x: GATE_X[i], y: SEA_Y + 0.15, z: GATE_Z[i], sx: 4, sy: 4, sz: 4, rotY: 0, color: i === 0 ? 0x38e0ff : 0x3a5a66, owner: this.group }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#bffcff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'WIPEOUT'); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({ key: 'wakesurf', name: 'WAKE SURF', glyph: 'W', bg: '#0e6f8a', rows: () => [
        { t: 'Wake Surf Ride', s: this.riding ? `Gate ${this.gateIdx + 1}/5 - ${Math.ceil(this.timeLeft)}s left` : `10:00-18:00 at ${CX}, ${CZ}`, c: '#38e0ff' },
        { t: 'Start a ride', s: 'Thread 5 gates', act: () => this.start() },
      ] });
    }
  }

  private build() {
    // Tow boat: one merged-ish group, hull + cabin + wake board, shared materials only.
    this.boat = new THREE.Group();
    const hullGeo = new THREE.BoxGeometry(2.6, 0.8, 6.4); this.geos.push(hullGeo);
    const hull = new THREE.Mesh(hullGeo, mats.std({ color: 0xd84a2a, roughness: 0.5, metalness: 0.3 }));
    hull.position.y = 0.35; hull.castShadow = false;
    const cabGeo = new THREE.BoxGeometry(2.0, 1.1, 2.2); this.geos.push(cabGeo);
    const cab = new THREE.Mesh(cabGeo, mats.std({ color: 0xf2f0e6, roughness: 0.4 }));
    cab.position.set(0, 1.25, 0.6); cab.castShadow = false;
    const winGeo = new THREE.BoxGeometry(2.05, 0.5, 1.4); this.geos.push(winGeo);
    const win = new THREE.Mesh(winGeo, mats.basic({ color: 0x1a4a66 }));
    win.position.set(0, 1.45, 0.6);
    const ropeGeo = new THREE.CylinderGeometry(0.04, 0.04, 13, 6); this.geos.push(ropeGeo);
    const rope = new THREE.Mesh(ropeGeo, mats.std({ color: 0xdddddd, roughness: 0.9 }));
    rope.rotation.x = Math.PI / 2; rope.position.set(0, 0.55, -8.2);
    this.boat.add(hull, cab, win, rope);
    this.boat.position.set(CX, SEA_Y, CZ - 14);
    this.group.add(this.boat);

    // Paddleboard (rider is a simple capsule-ish mesh standing on it).
    const boardGeo = new THREE.BoxGeometry(0.7, 0.12, 2.6); this.geos.push(boardGeo);
    this.board = new THREE.Mesh(boardGeo, mats.std({ color: 0x22c8e8, roughness: 0.35 }));
    this.board.position.set(CX, SEA_Y + 0.25, CZ);
    this.board.visible = false;
    this.group.add(this.board);
    const riderGeo = new THREE.CapsuleGeometry(0.32, 0.9, 3, 8); this.geos.push(riderGeo);
    this.boardRider = new THREE.Mesh(riderGeo, mats.std({ color: 0xffd23f, roughness: 0.7 }));
    this.boardRider.position.set(CX, SEA_Y + 0.9, CZ);
    this.boardRider.visible = false;
    this.group.add(this.boardRider);
    this.spawnSwimmers();
  }

  private spawnSwimmers() {
    for (let i = 0; i < 2; i++) {
      const m = new CharacterModel(i ? MODELS['woman'] ?? MODELS.man : MODELS.man ?? MODELS['man']);
      m.applyLook(randomLook('beach', i === 1, () => 0.3 + i * 0.2));
      m.object.position.set(CX - 37 + i * 30, SEA_Y + 0.4, CZ + 15 + i * 40);
      m.object.visible = false;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.swimmer.push(m);
    }
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }

  private start() {
    if (this.riding || this.disposed) return;
    if (this.game.dead || this.game.player.vehicle) return;
    if (!this.inHours()) { this.game.hud.toast('WAKE SURF CLOSED', 'Open 10:00-18:00'); return; }
    if (typeof this.game.city?.isWater === 'function' && !this.game.city.isWater(CX, CZ)) {
      this.game.hud.toast('NO WATER HERE', `Try the shore south of ${CX}, ${CZ}`); return;
    }
    this.riding = true; this.timeLeft = RIDE_TIME; this.gateIdx = 0; this.gateTimer = 0;
    this.wakeStrong = 8; this.fadeT = 0; this.wipes = 0; this.progress = 0; this.lateral = 0;
    this.swimT = 0; this.bumpCd = 0; this.swimPause = 0;
    this.board.visible = true; this.boardRider.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'wake-surf', text: 'Thread 5 wake gates' });
    this.game.hud.toast('WAKE SURF RIDE', 'Ride the lip at each glowing gate');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  private completeGate() {
    const fast = this.gateTimer < 40;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'wake surf gate' });
    this.game.hud.toast(fast ? 'FAST LIP - DOUBLE' : 'GATE RIDEN', `+${pay} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    this.wakeStrong = 8; this.fadeT = 0; this.gateTimer = 0; this.gatePassed = false;
    this.hoops[this.gateIdx]?.setColor(0x3cdc5a);
    this.gateIdx++;
    if (this.gateIdx >= GATE_Z.length) { this.end(true, 'COURSE CLEARED'); return; }
    this.hoops[this.gateIdx]?.setColor(0x38e0ff);
    this.blip.x = GATE_X[this.gateIdx]; this.blip.z = GATE_Z[this.gateIdx];
  }

  private wipe(reason: string) {
    this.wipes++;
    this.game.hud.toast('WIPEOUT', `${reason} - ${2 - this.wipes} left`);
    this.sound('/assets/audio/kenney-impact-sounds/splash_001.ogg', 0.5);
    this.progress = Math.max(0, this.progress - 8);
    this.lateral = 0; this.wakeStrong = 8; this.fadeT = 0;
    if (this.wipes >= 2) this.end(false, 'WIPED OUT TWICE');
  }

  private end(win: boolean, why: string) {
    if (!this.riding) return;
    this.riding = false;
    this.board.visible = false; this.boardRider.visible = false;
    for (const s of this.swimmer) s.object.visible = false;
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'wake-surf' });
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'wake surf finish' });
      this.game.hud.toast('WAKE SURF CHAMPION', `${why} - +${PAY.big} dollars`);
    } else this.game.hud.toast('RIDE OVER', why);
    this.setHud('');
    if (this.game.player) { this.game.player.position.set(CX, 1, CZ + 6); this.game.player.facing = Math.PI; }
  }

  private sound(path: string, volume: number) {
    (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.riding; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    for (const h of this.hoops) h.setVisible(this.riding);
    if (!near) return;

    // Tow boat patrols the course whether riding or not; Boats' Wake gets foam when available.
    const t = this.game.time;
    const boatZ = CZ - 14 + Math.sin(t * 0.12) * 6;
    this.boat.position.set(CX, SEA_Y + 0.06 * Math.sin(t * 2.1), boatZ);
    this.boat.rotation.y = Math.cos(t * 0.12) * 0.06;
    this.wakeAcc += dt;
    if (this.wakeAcc > 0.25) {
      this.wakeAcc = 0;
      const boats: any = this.game.feature('Boats');
      if (boats?.wake?.spawn) boats.wake.spawn(CX, SEA_Y + 0.1, boatZ - 3.4, 2.2, 2.2, 0.8, 0.4, -1.2, 1.4);
    }

    const player = this.game.player;
    if (!this.riding) {
      const onFoot = !player.vehicle && !this.game.dead;
      const dStart = (player.position.x - CX) ** 2 + (player.position.z - CZ) ** 2;
      if (onFoot && dStart < 36 && this.inHours()) {
        (this.game as any).interact?.offer({ id: 'wake-surf-start', x: CX, y: 1, z: CZ, r: 6, priority: 6, label: `Start a Wake Surf Ride - ${RIDE_TIME}s`, act: () => this.start() });
        this.setHud(`WAKE SURF RIDE - 5 gates, ${RIDE_TIME} seconds, ${PAY.big} dollars to finish`);
      } else if (onFoot && dStart < 36) {
        this.setHud('Wake Surf Ride - open 10:00-18:00');
      } else this.setHud('');
      this.wakeRing.set(CX, SEA_Y + 0.12, CZ, 6 + Math.sin(t * 2) * 0.6);
      this.wakeRing.setColor(this.inHours() ? 0x7df3ff : 0x445566);
      this.hoops[0]?.setColor(this.inHours() ? 0x38e0ff : 0x445566);
      return;
    }

    // --- Live ride: 1 Hz wake / swimmer logic, smooth board motion every frame. ---
    this.hourAcc += dt;
    if (this.hourAcc >= 1) {
      this.hourAcc = 0;
      this.timeLeft -= 1; this.gateTimer += 1;
      if (this.wakeStrong > 0) { this.wakeStrong -= 1; this.fadeT = 0; }
      else { this.fadeT += 1; if (this.fadeT > 6) this.wipe('Wake faded - lost the lip'); }
      this.swimT += 1;
      if (this.swimT >= 25) { this.swimT = 0; this.repositionSwimmer(); }
      if (this.bumpCd > 0) this.bumpCd -= 1;
      if (this.timeLeft <= 0) this.end(false, 'OUT OF TIME');
    }
    if (!this.riding) return;

    const strong = this.wakeStrong > 0;
    this.speed = strong ? 4.6 : 2.6;
    if (!strong) this.lateral += dt * 1.1; // faded wake pushes sideways
    this.progress += this.speed * dt;
    const bx = GATE_X[this.gateIdx] + this.lateral * (this.gateIdx % 2 ? 1 : -1) * (strong ? 0 : 1);
    const bz = CZ + this.progress;
    this.board.position.set(bx, SEA_Y + 0.25 + 0.08 * Math.sin(t * 5), bz);
    this.boardRider.position.set(bx, SEA_Y + 0.95 + 0.08 * Math.sin(t * 5), bz);
    this.boardRider.rotation.y = Math.sin(t * 3) * 0.15;
    this.boat.position.set(bx - 0, SEA_Y, bz - 14); // tow boat stays 14 m behind the board
    this.boat.rotation.y = 0;
    player.position.set(bx, SEA_Y + 0.5, bz);
    player.facing = 0;
    this.wakeRing.set(bx, SEA_Y + 0.12, bz - 2, strong ? 5 : 3);
    this.wakeRing.setColor(strong ? 0x38e0ff : 0xff8844);
    this.game.frameBlips.push(this.blip);

    // Gate hold offer (1 s): board must be within 7 m of the current gate.
    const gz = GATE_Z[this.gateIdx], gx = GATE_X[this.gateIdx];
    const dGate = (bx - gx) ** 2 + (bz - gz) ** 2;
    if (dGate < 49) {
      (this.game as any).interact?.offer({ id: `wake-surf-gate-${this.gateIdx}`, x: gx, y: 1, z: gz, r: 7, priority: 8, hold: 1, label: `Ride the lip - Gate ${this.gateIdx + 1} of 5`, act: () => { if (this.riding && this.gateIdx < GATE_Z.length) this.completeGate(); } });
    } else if (!this.gatePassed && bz > gz + 10) {
      this.gatePassed = true; // passed the gate without holding: wipe out once
      this.wipe('Skipped the gate');
    }

    this.updateSwimmers(dt, bx, bz);
    const hud = `GATE ${Math.min(this.gateIdx + 1, 5)}/5  TIME ${Math.max(0, Math.ceil(this.timeLeft))}s  ${strong ? `WAKE STRONG ${this.wakeStrong}s` : `WAKE FADING ${Math.max(0, 6 - this.fadeT)}s`}  WIPES ${this.wipes}/2`;
    if (hud !== this.lastGateHud) { this.lastGateHud = hud; this.setHud(hud); }
  }

  private repositionSwimmer() {
    const idx = this.swimmer.length ? 1 - Math.round(this.game.time / 25) % 2 : 0;
    const m = this.swimmer[idx]; if (!m) return;
    this.swimIdx = idx;
    const bz = CZ + this.progress + 18;
    this.swimX = GATE_X[this.gateIdx] - 14; this.swimZ = bz; this.swimDir = 1; this.swimPause = 0;
    m.object.position.set(this.swimX, SEA_Y + 0.35, this.swimZ);
    m.object.visible = true;
    m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
    this.game.hud.toast('SWIMMER IN THE WAKE', 'Watch for a bump');
  }

  private updateSwimmers(dt: number, bx: number, bz: number) {
    if (this.bumpCd > 0) return;
    const m = this.swimmer[this.swimIdx]; if (!m || !m.object.visible) return;
    if (this.swimPause > 0) { this.swimPause -= dt; return; }
    this.swimX += this.swimDir * 3 * dt;
    m.object.position.set(this.swimX, SEA_Y + 0.35 + 0.06 * Math.sin(this.game.time * 3), this.swimZ);
    m.object.rotation.y = this.swimDir > 0 ? Math.PI / 2 : -Math.PI / 2;
    if (Math.abs(this.swimX - bx) < 3 && Math.abs(this.swimZ - bz) < 3) {
      this.bumpCd = 4; this.swimPause = 3;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('BUMPER SWIMMER', '-10 seconds');
      this.sound('/assets/audio/kenney-impact-sounds/splash_001.ogg', 0.4);
    }
    if (Math.abs(this.swimX - GATE_X[this.gateIdx]) > 20) m.object.visible = false;
  }

  debug() { return { active: this.riding, visible: this.group.visible, gates: this.gateIdx, timeLeft: Math.ceil(this.timeLeft), wipes: this.wipes }; }

  dispose() {
    this.disposed = true;
    if (this.riding) this.riding = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const h of this.hoops) h.remove();
    this.startRing?.remove(); this.wakeRing?.remove();
    this.hud?.remove();
    delete (this.game as any).wakeSurfRide;
  }
}
