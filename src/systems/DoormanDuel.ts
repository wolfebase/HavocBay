/**
 * S1946 - Doorman Duel: the door is the shield.
 * The fun is a fight behind a door: swing the door open as a shield, block a
 * punch while it is shut, then strike only when the rival steps into the
 * doorway. You time the door instead of trading blows.
 * Rival paces the sidewalk in front of a doorway on the z=93 wall (11 m off
 * the z=82 road, 20 m off the x=-410 road). Win 3 rounds of door-timed strikes in 3 minutes for
 * PAY.gig. A strike blocked by the shut door costs 10 s; a rival caught in
 * the road adds 10 heat. Hours 19:00-23:00, on foot. Tap offers: swing,
 * block, strike. At most 6 local queue peds + 1 rival (R9), 1 door mesh,
 * 1 ring batch, 1 blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = -390, WALL_Z = 93; // wall line: 11 m off the z=82 road, 20 m off the x=-410 road
const DOOR_X = -390.1, HINGE_X = -391.2;
const NEAR = 300, OPEN_H = 19, CLOSE_H = 23;
const RUN_S = 180, ROUNDS = 3, DOOR_OPEN = 1.6, DOOR_CYCLE = 4.4;
const _m = new THREE.Matrix4();
const _col = new THREE.Color();

type RivalMode = 'pace' | 'lunge' | 'windup' | 'recoil' | 'road';

export class DoormanDuel implements System {
  static anchor = { x: CX, z: WALL_Z, r: 140 };
  private group = new THREE.Group();
  private doorPivot = new THREE.Group();
  private rings: ReturnType<typeof inst.batch> | null = null;
  private blip: Blip = { x: CX, z: WALL_Z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private rounds = 0;
  private wins = 0;
  private races = 0;
  private left = 0;
  private doorPhase = 0;
  private doorAngle = 0;
  private doorManual = 0;
  private doorShake = 0;
  private rx = -396;
  private rz = 91.5;
  private rYaw = 0;
  private mode: RivalMode = 'pace';
  private modeT = 0;
  private lungeCd = 0;
  private windCd = 0;
  private heatCd = 0;
  private strikeCd = 0;
  private blockCd = 0;
  private blockUntil = -1;
  private lastRingX = 1e9;
  private lastRingZ = 1e9;
  private rival: CharacterModel;
  private queue: CharacterModel[] = [];
  private cityPeds = 0;

  constructor(private game: Game) {
    (game as any).doormanDuel = this;
    this.group.name = 'doorman-duel';
    game.gfx.scene.add(this.group);
    try { this.cityPeds = (game as any).pedestrians?.peds?.length ?? 0; } catch { this.cityPeds = 0; } // city peds may stream in/out; queue is local
    props.add(this.group, 'stall', { x: CX - 7, z: WALL_Z, rotY: Math.PI, text: 'DOOR DUEL', color: 0xff2266 });
    props.add(this.group, 'lamp', { x: CX + 7, z: WALL_Z });
    props.add(this.group, 'neon', { x: CX, y: 3.8, z: WALL_Z + 1.1, rotY: Math.PI, text: 'DOOR', color: 0xff2266 });
    props.add(this.group, 'crates', { x: CX + 4, z: WALL_Z + 0.6, rotY: 0.3, color: 0xffd23f });
    this.buildDoor();
    this.rings = inst.batch('ring', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(1.6, 1.6, 1.6), color: 0xffd23f });
    for (let i = 0; i < 3; i++) { _m.makeTranslation(0, 0.05, 0); this.rings.setMatrixAt(i, _m); }
    this.rings.visible = true;
    this.rival = this.makePed(0, -396, 91.5);
    for (let i = 0; i < 5; i++) this.queue.push(this.makePed(i + 1, CX - 9 + i * 4.4, WALL_Z + 2.6));
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down at the door'); });
  }

  private makePed(i: number, x: number, z: number): CharacterModel {
    const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
    m.applyLook(randomLook(i % 3 ? 'gang' : 'worker', i % 2 === 1, () => 0.15 + i * 0.11));
    m.object.position.set(x, 0, z);
    m.object.rotation.y = i === 0 ? 0 : Math.PI;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    return m;
  }

  private buildDoor() {
    // Static wall + frame merged into one mesh; the doorway gap is 2.6 m wide.
    const parts: THREE.BufferGeometry[] = [];
    const wall = (x: number) => { const g = new THREE.BoxGeometry(4.2, 2.6, 0.25).toNonIndexed(); g.translate(x, 1.3, WALL_Z); parts.push(g); };
    wall(-393.6); wall(-386.6);
    for (const x of [HINGE_X - 0.15, DOOR_X + 1.45]) { const g = new THREE.BoxGeometry(0.3, 2.6, 0.3).toNonIndexed(); g.translate(x, 1.3, WALL_Z); parts.push(g); }
    const lintel = new THREE.BoxGeometry(3.1, 0.35, 0.3).toNonIndexed(); lintel.translate(DOOR_X - 0.15, 2.62, WALL_Z); parts.push(lintel);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x5a3d2a, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // The one moving door mesh: panel + handle merged, pivoted on the hinge.
    const panel = new THREE.BoxGeometry(2.2, 2.3, 0.12).toNonIndexed(); panel.translate(1.1, 1.2, 0);
    const handle = new THREE.BoxGeometry(0.16, 0.16, 0.14).toNonIndexed(); handle.translate(1.95, 1.15, 0.12);
    const dgeo = mergeGeometries([panel, handle], false);
    panel.dispose(); handle.dispose();
    if (dgeo) {
      const door = new THREE.Mesh(dgeo, mats.std({ color: 0x8a4a1e, roughness: 0.7 }));
      door.castShadow = false;
      this.doorPivot.add(door);
    }
    this.doorPivot.position.set(HINGE_X, 0, WALL_Z);
    this.group.add(this.doorPivot);
  }

  busy(): boolean { return this.active; }
  debug() {
    return { active: this.active, visible: this.group.visible, rounds: this.rounds, timeLeft: Math.max(0, Math.ceil(this.left)),
      door: Math.round(this.doorAngle * 10) / 10, rivalInDoorway: this.inDoorway(), mode: this.mode, open: this.open(),
      cityPeds: this.cityPeds, wins: this.wins, x: CX, z: WALL_Z };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private inDoorway(): boolean { return this.mode === 'lunge' && this.rz > 92.6 && Math.abs(this.rx - DOOR_X) < 1.8 && this.doorAngle > 0.9; }

  start() {
    if (this.active || this.disposed || this.game.dead || !this.open()) return;
    if (this.game.player.vehicle) return;
    this.active = true; this.races++;
    this.rounds = 0; this.left = RUN_S; this.doorManual = 0; this.doorPhase = 0;
    this.rx = -399; this.rz = 91.5; this.mode = 'pace'; this.modeT = 0;
    this.lungeCd = 1.5; this.windCd = 2; this.heatCd = 0; this.strikeCd = 0; this.blockCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'doorman-duel', text: 'Win 3 door-timed rounds' });
    this.game.hud.toast('DOORMAN DUEL', `Swing the door, block punches, strike in the doorway - ${PAY.gig} dollars`);
    this.sound('select_001.ogg');
  }

  stop() { if (this.active) this.end(false, 'Duel called off'); }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.mode = 'pace'; this.modeT = 0;
    if (won) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'doorman duel win' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'doorman-duel', text: 'Doorman duel won' });
      this.game.hud.toast('DOOR HELD!', `3 rounds - +${PAY.gig} dollars`);
      this.sound('bong_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'doorman-duel', text: why });
      this.game.hud.toast('DOOR LOST', why);
    }
    this.setHud('');
  }

  private sound(f: string) { try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${f}`, { volume: 0.5 }); } catch { /* optional */ } }

  private doSwing() {
    if (!this.active || this.doorAngle > 1.2) return;
    this.doorManual = 1.3; this.doorPhase = 2.2;
    this.game.hud.toast('DOOR SWUNG', 'The doorway is open - strike when he steps in');
    this.sound('select_001.ogg');
  }

  private doBlock() {
    if (!this.active || this.game.time < this.blockCd) return;
    this.blockCd = this.game.time + 0.4;
    this.blockUntil = this.game.time + 0.9;
    this.sound('bong_001.ogg');
  }

  private tryStrike() {
    if (!this.active || this.strikeCd > 0) return;
    this.strikeCd = 0.6;
    if (this.inDoorway()) {
      this.rounds++;
      this.mode = 'recoil'; this.modeT = 0;
      this.lungeCd = 2.5; this.windCd = 2;
      this.game.hud.toast(`ROUND ${this.rounds}/3!`, this.rounds >= ROUNDS ? 'The door holds!' : 'Caught in the doorway - next round');
      this.sound('bong_001.ogg');
      if (this.rounds >= ROUNDS) this.end(true, 'Three door-timed strikes');
      return;
    }
    this.left -= 10;
    this.game.hud.toast('BLOCKED BY THE DOOR', '-10 s - wait for the doorway, not the door');
    this.mode = 'road'; this.modeT = 0; // rival steps out into the road taunting
    this.sound('select_001.ogg');
  }

  private stepDoor(d: number) {
    this.doorShake = Math.max(0, this.doorShake - d * 3);
    if (this.doorManual > 0) {
      this.doorManual -= d;
      this.doorAngle += (DOOR_OPEN - this.doorAngle) * Math.min(1, d * 8);
      if (this.doorManual <= 0) this.doorPhase = 2.2;
    } else {
      this.doorPhase += d;
      if (this.doorPhase >= DOOR_CYCLE) this.doorPhase -= DOOR_CYCLE;
      const t = this.doorPhase;
      this.doorAngle = t < 1.0 ? 0 : t < 2.2 ? (t - 1.0) / 1.2 * DOOR_OPEN : t < 4.0 ? DOOR_OPEN : Math.max(0, DOOR_OPEN * (1 - (t - 4.0) / 0.4));
    }
    this.doorPivot.rotation.y = this.doorAngle + Math.sin(this.game.time * 40) * 0.02 * this.doorShake;
  }

  private stepRival(d: number) {
    this.lungeCd -= d; this.windCd -= d; this.heatCd -= d;
    const speed = 1.5 + this.rounds * 0.35;
    this.modeT += d;
    if (this.mode === 'pace') {
      this.rx += (this.rx < -392 ? 1 : -1) * speed * d * 0.5 + (this.rx < DOOR_X ? speed * d : -speed * d) * 0.5;
      if (this.rx > -379.5) this.rx = -379.5; if (this.rx < -400.5) this.rx = -400.5;
      this.rz += (91.5 - this.rz) * Math.min(1, d * 3);
      if (this.doorAngle > 1.2 && this.lungeCd <= 0 && Math.abs(this.rx - DOOR_X) < 4.5) { this.mode = 'lunge'; this.modeT = 0; }
      else if (this.doorAngle < 0.3 && this.windCd <= 0 && Math.abs(this.rx - DOOR_X) < 4) { this.mode = 'windup'; this.modeT = 0; this.rival.play('punch', 0.1); }
    } else if (this.mode === 'lunge') {
      this.rx += (DOOR_X - this.rx) * Math.min(1, d * 5);
      this.rz += (93.4 - this.rz) * Math.min(1, d * 5);
      if (this.modeT > 1.3) { this.mode = 'pace'; this.modeT = 0; this.lungeCd = 3.2 + this.rounds * 0.4; }
    } else if (this.mode === 'windup') {
      this.rx += (DOOR_X - this.rx) * Math.min(1, d * 4);
      if (this.modeT >= 0.9) {
        this.windCd = 3 + this.rounds * 0.5;
        if (this.game.time < this.blockUntil) { this.game.hud.toast('BLOCKED!', 'The door takes the punch'); this.mode = 'recoil'; }
        else { this.left -= 10; this.doorShake = 1; this.game.hud.toast('PUNCH THROUGH!', '-10 s - block while the door is shut'); this.mode = 'recoil'; }
        this.modeT = 0;
      }
    } else if (this.mode === 'recoil') {
      this.rz += (91.5 - this.rz) * Math.min(1, d * 3);
      if (this.modeT > 1.0) { this.mode = 'pace'; this.modeT = 0; }
    } else { // road: taunt in the lane, then back to the sidewalk
      this.rz += (84.8 - this.rz) * Math.min(1, d * 3);
      if (this.modeT > 2) { this.mode = 'pace'; this.modeT = 0; }
    }
    this.rival.object.position.set(this.rx, 0, this.rz);
    this.rYaw = Math.atan2(DOOR_X - this.rx, WALL_Z - this.rz);
    this.rival.object.rotation.y = this.rYaw;
    this.rival.locomote(this.mode === 'pace' ? speed : 0);
    if (this.active && this.rz < 87.5 && this.heatCd <= 0) {
      this.heatCd = 5;
      try { this.game.wanted?.addHeat(10); } catch { /* heat optional */ }
      this.game.hud.toast('RIVAL IN THE ROAD', '+10 heat - get him back on the sidewalk');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private syncRings() {
    if (!this.rings) return;
    _m.makeTranslation(DOOR_X, 0.05, WALL_Z);
    this.rings.setMatrixAt(0, _m);
    this.rings.setColorAt(0, _col.setHex(this.active ? (this.inDoorway() ? 0x3cdc5a : this.doorAngle > 0.9 ? 0xffd23f : 0xff5533) : 0xffd23f));
    if (Math.abs(this.rx - this.lastRingX) > 0.05 || Math.abs(this.rz - this.lastRingZ) > 0.05) {
      this.lastRingX = this.rx; this.lastRingZ = this.rz;
      _m.makeTranslation(this.rx, 0.05, this.rz);
      this.rings.setMatrixAt(1, _m);
      this.rings.setColorAt(1, _col.setHex(0xff5533));
    }
    _m.makeTranslation(CX - 7, 0.05, WALL_Z);
    this.rings.setMatrixAt(2, _m);
    this.rings.setColorAt(2, _col.setHex(0xff2266));
  }

  update(dt: number) {
    if (this.disposed) return;
    const g = this.game, d = Math.min(dt, 0.05);
    const cam = g.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - WALL_Z) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) { this.setHud(''); return; }
    this.stepDoor(d);
    if (this.active) {
      this.left -= d; this.strikeCd -= d;
      if (this.left <= 0) { this.end(false, `Out of time after ${this.rounds}/${ROUNDS} rounds`); return; }
      const p = g.player.position;
      if (g.dead || g.player.vehicle || Math.hypot(p.x - CX, p.z - WALL_Z) > 25) { this.end(false, 'You left the door'); return; }
      this.stepRival(d);
      this.syncRings();
      this.blip.x = DOOR_X; this.blip.z = WALL_Z; this.blip.color = this.inDoorway() ? '#3cdc5a' : '#ff5533'; this.blip.size = 10;
      g.frameBlips.push(this.blip);
      const nearDoor = Math.hypot(p.x - DOOR_X, p.z - WALL_Z) < 8 && !g.player.vehicle && !g.dead;
      if (nearDoor) {
        (g as any).interact?.offer({ id: 'doorman-duel-strike', x: DOOR_X, y: 1, z: WALL_Z, r: 8, priority: this.inDoorway() ? 6 : 2,
          label: this.inDoorway() ? 'STRIKE - he is in the doorway!' : `Strike the doorway (${this.rounds}/${ROUNDS})`, act: () => this.tryStrike() });
        (g as any).interact?.offer({ id: 'doorman-duel-block', x: DOOR_X, y: 1, z: WALL_Z, r: 8, priority: this.mode === 'windup' ? 7 : 3,
          label: this.mode === 'windup' ? 'BLOCK the punch!' : 'Block with the door', act: () => this.doBlock() });
        (g as any).interact?.offer({ id: 'doorman-duel-swing', x: DOOR_X, y: 1, z: WALL_Z, r: 8, priority: 1,
          label: 'Swing the door open', act: () => this.doSwing() });
      }
      const state = this.inDoorway() ? 'OPEN - STRIKE!' : this.mode === 'windup' ? 'PUNCH INCOMING - BLOCK!' : this.doorAngle > 0.9 ? 'Door open' : 'Door shut';
      this.setHud(`DOORMAN ${this.rounds}/${ROUNDS} - ${Math.ceil(this.left)}s - ${state}`);
    } else {
      if (camNear && Math.hypot(cam.x - CX, cam.z - WALL_Z) < 120) {
        this.rival.object.position.set(this.rx, 0, this.rz);
        this.rival.locomote(0);
        for (const q of this.queue) q.update(d);
        this.rival.update(d);
      }
      this.syncRings();
      this.blip.x = CX; this.blip.z = WALL_Z; this.blip.color = this.open() ? '#ffd23f' : '#8a8f96'; this.blip.size = 8;
      g.frameBlips.push(this.blip);
      const p = g.player.position;
      if (this.open() && !g.dead && !g.player.vehicle && Math.hypot(p.x - CX, p.z - WALL_Z) < 9) {
        (g as any).interact?.offer({ id: 'doorman-duel-start', x: CX, y: 1, z: WALL_Z, r: 9, priority: 3,
          label: `Start a Doorman Duel - 3 rounds, pays ${PAY.gig} dollars`, act: () => this.start() });
        this.setHud(`DOOR DUEL - 3 rounds, pays ${PAY.gig} dollars - strike only in the doorway`);
      } else this.setHud('');
    }
    if (this.active && Math.hypot(cam.x - CX, cam.z - WALL_Z) < 120) {
      this.rival.update(d);
      for (const q of this.queue) q.update(d);
    }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.rings?.dispose(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !(m.geometry as any)?.userData?.shared) m.geometry?.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).doormanDuel;
  }
}
