import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, LOOKS } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 176, CZ = -308;
const NEAR = 280;
const ROUND_S = 240;
const HIDE_S = 15;
const SPOT_R = 3.4;
const SEE_R = 5.5;
const CHASE_R = 32;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Spot { x: number; z: number; done: boolean; kind: string }
interface Seeker {
  model: CharacterModel;
  x: number; z: number; yaw: number;
  wx: number; wz: number; targetSpot: number;
}

export class HideAndSeek implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // neon, stall, extra lamps, barriers, cones, crates, spot dressing: run only
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb340', size: 9 };
  private spots: Spot[] = [];
  private seekers: Seeker[] = [];
  private rings: InstBatch | null = null;
  private beams: InstBatch | null = null;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private active = false;
  private open = false;
  private roundLeft = ROUND_S;
  private hiddenIdx = -1;
  private hideT = 0;
  private alertT = 0;
  private spotCd = 0;
  private acc = 0;
  private prevH = -1;
  private ringsDirty = true;

  constructor(private game: Game) {
    (game as any).hideAndSeek = this;
    this.group.name = 'hide-and-seek';
    this.game.gfx.scene.add(this.group);
    this.runGroup.name = 'hide-and-seek-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe1a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRound(false, true); });
    this.refreshRings();
  }

  busy() { return this.active; }
  start() { void this.startRound(); }
  stop() { this.endRound(false, true); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private build() {
    // Hub on the east pavement of street x=164; everything stays east of x=174, out of the lanes.
    props.add(this.group, 'sign', { x: CX, z: CZ + 5, rotY: Math.PI, text: 'HIDE\nAND SEEK', color: 0xd99a4a });
    props.add(this.group, 'lamp', { x: CX - 2.2, z: CZ + 5.6, color: 0xd99a4a });
    props.add(this.runGroup, 'neon', { x: CX - 1.5, y: 4.2, z: CZ + 5, rotY: Math.PI, text: 'COUNT TO TEN', color: 0xffb340 });
    props.add(this.runGroup, 'stall', { x: CX + 4.5, z: CZ + 5.2, rotY: Math.PI, text: 'SEEKERS', color: 0xffb340 });
    props.add(this.runGroup, 'lamp', { x: CX + 2.2, z: CZ + 5.6, color: 0xffb340 });
    props.add(this.runGroup, 'barrier', { x: CX - 1.8, z: CZ + 4.6, rotY: 0.2, color: 0xffb340 });
    props.add(this.runGroup, 'barrier', { x: CX + 6.5, z: CZ + 4.6, rotY: -0.15, color: 0xffb340 });
    props.add(this.runGroup, 'cones', { x: CX - 1, z: CZ + 6.5, rotY: 0.3, color: 0xf0621c });
    props.add(this.runGroup, 'crates', { x: CX + 8.5, z: CZ + 6, rotY: 0.4 });
    try {
      this.car = this.game.spawnVehicle('police', new THREE.Vector3(CX + 13, 0.9, CZ - 3), Math.PI / 2, 0x2a3f66);
      if (this.car) this.car.input.handbrake = true;
    } catch { this.car = null; }
    // Four hide spots on the pavements of streets x=164 and x=246 (or the open block between).
    const defs: [number, number, string][] = [
      [237, -308, 'crates'], [214, -308, 'barrier'], [237, -288, 'tank'], [237, -344, 'barrier'],
    ];
    for (const [x, z, kind] of defs) {
      this.spots.push({ x, z, done: false, kind });
      if (kind === 'crates') props.add(this.runGroup, 'crates', { x: x - 5, z: z + 5, rotY: 0.45 });
      else if (kind === 'tank') props.add(this.runGroup, 'tank', { x: x - 5, z: z + 5, rotY: 0.3, text: 'HIDE HERE' });
      else props.add(this.runGroup, 'barrier', { x: x - 5, z: z + 5, rotY: 0.3, color: 0xffb340 });
      props.add(this.runGroup, 'lamp', { x: x - 4, z: z - 5, color: 0xffb340 });
      props.add(this.runGroup, 'cones', { x: x - 8, z: z - 5, rotY: 0.4, color: 0xf0621c });
    }
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(3.5, 1, 3.5), color: 0xffb340 });
    this.beams = inst.batch('beam', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.5, 16, 0.5), color: 0xffb340 });
    // Four local seekers (game.pedestrians / FootCops may not exist on phones): they walk themselves.
    for (let i = 0; i < 4; i++) {
      const female = i % 2 === 1;
      const model = new CharacterModel(female ? MODELS.woman : MODELS.man);
      model.applyLook(female ? LOOKS.officerF : LOOKS.officer);
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      const x = CX + 2 + i * 8, z = CZ + 3 + (i % 2) * 3;
      model.object.position.set(x, 0, z);
      this.group.add(model.object);
      this.seekers.push({ model, x, z, yaw: 0, wx: x, wz: z, targetSpot: -1 });
    }
  }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= 19 || h < 1; }

  private async startRound() {
    if (this.active || this.disposed || this.game.player.vehicle || this.game.dead) return;
    if (!this.isOpen()) { this.game.hud.toast('HIDE AND SEEK CLOSED', 'Runs 19:00-01:00'); return; }
    const dlg = (this.game as any).dialogue;
    if (dlg?.play) {
      const pick = await dlg.play([
        { who: 'Officer', text: 'We count to ten, then we search. Hide in a glowing spot for 15 seconds and it pays. But a spot burns after that - keep moving.' },
        { who: 'player', text: 'What is in it for me?', choice: [{ label: 'Count to ten', value: 'yes' }, { label: 'Not now', value: 'no' }] },
      ]);
      if (this.disposed || this.active || pick === 'no' || pick === undefined) return;
    }
    this.active = true;
    this.roundLeft = ROUND_S;
    this.hiddenIdx = -1; this.hideT = 0; this.alertT = 0; this.spotCd = 0;
    for (const s of this.spots) s.done = false;
    for (let i = 0; i < this.seekers.length; i++) {
      const sk = this.seekers[i];
      sk.x = CX + 2 + i * 8; sk.z = CZ + 4; sk.wx = sk.x; sk.wz = sk.z; sk.targetSpot = -1;
      sk.model.object.position.set(sk.x, 0, sk.z);
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'hide-and-seek', text: 'Hide in all 4 spots for 15 seconds each' });
    this.game.hud.toast('COUNT TO TEN', 'Hide in a glowing spot - 15 seconds pays');
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    this.ringsDirty = true;
  }

  private endRound(win: boolean, died = false) {
    if (!this.active) return;
    this.active = false;
    this.hiddenIdx = -1; this.hideT = 0; this.alertT = 0;
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'hide-and-seek' });
    if (!died) this.game.hud.toast(win ? 'ALL FOUR HIDDEN' : 'TIME UP', win ? 'The seekers never found you' : 'You ran out of night');
    this.ringsDirty = true;
  }

  private enterHide(i: number) {
    if (!this.active || this.hiddenIdx >= 0 || this.spots[i].done) return;
    this.hiddenIdx = i; this.hideT = 0;
    this.game.hud.toast('HIDDEN', 'Stay put - 15 seconds to pay');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private leaveHide() {
    if (this.hiddenIdx < 0) return;
    this.hiddenIdx = -1; this.hideT = 0;
    this.ringsDirty = true;
  }

  private completeSpot(i: number) {
    const s = this.spots[i];
    s.done = true;
    this.hiddenIdx = -1; this.hideT = 0;
    this.alertT = 8;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'hide and seek spot' });
    this.game.hud.toast('SPOT BANKED', `+${PAY.job} dollars - the seekers learned that spot, move!`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    this.ringsDirty = true;
    if (this.spots.every((q) => q.done)) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'hide and seek all spots' });
      this.game.hud.toast('ALL FOUR HIDDEN', `Gig banked  +${PAY.gig} dollars`);
      this.endRound(true);
    }
  }

  private spotted() {
    this.spotCd = 6;
    if (this.roundLeft > 10) this.roundLeft -= 10; else this.roundLeft = 0;
    try { this.game.wanted?.addHeat?.(25); } catch { /* wanted may be absent */ }
    this.game.hud.toast('SPOTTED', '+25 heat and 10 seconds gone - hide again');
    this.sound('/assets/audio/kenney-interface-sounds/back_001.ogg');
  }

  private sound(url: string) {
    try { (this.game as any).audio?.play(url, { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* no audio */ }
  }

  private refreshRings() {
    if (!this.ringsDirty || !this.rings || !this.beams) return;
    this.ringsDirty = false;
    for (let i = 0; i < this.spots.length; i++) {
      const s = this.spots[i];
      _m.makeTranslation(s.x, 0.06, s.z);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(s.done ? 0x3cdc5a : this.hiddenIdx === i ? 0x66ff99 : 0xffb340));
      _m.makeTranslation(s.x, 0, s.z);
      this.beams.setMatrixAt(i, _m);
      this.beams.setColorAt(i, _c.setHex(s.done ? 0x3cdc5a : this.hiddenIdx === i ? 0x66ff99 : 0xffb340));
      this.rings.handles[i]?.setVisible(this.active);
      this.beams.handles[i]?.setVisible(this.active && !s.done);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.runGroup.visible = this.active;
    if (!near) return;
    const h = this.game.gfx.timeOfDay;
    if (h !== this.prevH) { this.open = this.isOpen(); this.prevH = h; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    // Start offer at the hub; hide offers at every live, undone spot.
    if (!this.active && onFoot && this.open && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'hide-and-seek-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
        label: `Hide and Seek - 4 spots, ${PAY.gig} dollars`,
        act: () => { void this.startRound(); },
      });
    } else if (this.active && onFoot && this.hiddenIdx < 0) {
      for (let i = 0; i < this.spots.length; i++) {
        const s = this.spots[i];
        if (s.done) continue;
        if ((p.x - s.x) ** 2 + (p.z - s.z) ** 2 < SPOT_R * SPOT_R) {
          (this.game as any).interact?.offer({
            id: `hide-and-seek-hide-${i}`, x: s.x, y: 1, z: s.z, r: SPOT_R, priority: 5,
            label: 'HIDE - stay 15 seconds',
            act: () => this.enterHide(i),
          });
          break;
        }
      }
    }
    // Blip: hub when idle/open, the spot you are in or the next undone spot while running.
    if (this.active) {
      const t = this.hiddenIdx >= 0 ? this.spots[this.hiddenIdx] : this.spots.find((q) => !q.done);
      if (t) { this.blip.x = t.x; this.blip.z = t.z; this.game.frameBlips.push(this.blip); }
    } else if (this.open) {
      this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip);
    }
    const d = Math.min(dt, 0.05);
    if (this.active && this.hiddenIdx >= 0) {
      const s = this.spots[this.hiddenIdx];
      if (!onFoot || (p.x - s.x) ** 2 + (p.z - s.z) ** 2 > 4.5 * 4.5) this.leaveHide();
      else {
        this.hideT += d;
        if (this.hideT >= HIDE_S) this.completeSpot(this.hiddenIdx);
      }
    }
    if (this.alertT > 0) this.alertT -= d;
    if (this.spotCd > 0) this.spotCd -= d;
    this.stepSeekers(d, p, onFoot);
    // 1 Hz: round clock and the spotted check.
    this.acc += d;
    if (this.acc >= 1) {
      this.acc -= 1;
      if (this.active && --this.roundLeft <= 0) { this.roundLeft = 0; this.endRound(false); }
      if (this.active && onFoot && this.hiddenIdx < 0 && this.spotCd <= 0) {
        for (const sk of this.seekers) {
          if ((p.x - sk.x) ** 2 + (p.z - sk.z) ** 2 < SEE_R * SEE_R) { this.spotted(); break; }
        }
      }
    }
    if (this.active) {
      const done = this.spots.filter((q) => q.done).length;
      const mm = Math.floor(this.roundLeft / 60), ss = String(this.roundLeft % 60).padStart(2, '0');
      this.setHud(this.hiddenIdx >= 0
        ? `HIDDEN  ${Math.ceil(HIDE_S - this.hideT)}s  -  spots ${done}/4  -  ${mm}:${ss} left`
        : `HIDE AND SEEK  spots ${done}/4  -  ${mm}:${ss} left  -  stay out of reach`);
    } else if (onFoot && this.open && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
      this.setHud('HIDE AND SEEK - hide in a glowing spot for 15 seconds');
    } else this.setHud('');
    this.refreshRings();
  }

  private stepSeekers(d: number, p: THREE.Vector3, onFoot: boolean) {
    for (let i = 0; i < this.seekers.length; i++) {
      const sk = this.seekers[i];
      let tx = sk.wx, tz = sk.wz, speed = this.active ? 2.6 : 1.4;
      const dp2 = (p.x - sk.x) ** 2 + (p.z - sk.z) ** 2;
      if (this.active && onFoot && this.hiddenIdx < 0 && dp2 < CHASE_R * CHASE_R) {
        tx = p.x; tz = p.z; speed = 4.6;
      } else if (this.active) {
        // Search: sweep the last paid spot while the alert is fresh, else the next undone spot.
        let target: Spot | null = null;
        if (this.alertT > 0) {
          const done = this.spots.filter((q) => q.done);
          target = done[done.length - 1] ?? null;
        } else if (this.hiddenIdx >= 0) {
          target = this.spots.find((q, qi) => !q.done && qi !== this.hiddenIdx) ?? null;
        } else {
          target = this.spots.find((q) => !q.done) ?? null;
        }
        if (target) {
          tx = target.x + ((i * 7) % 5 - 2) * 2; tz = target.z + ((i * 5) % 5 - 2) * 2;
          speed = this.alertT > 0 ? 3.6 : 2.6;
        } else if ((tx - sk.x) ** 2 + (tz - sk.z) ** 2 < 2.25) {
          sk.wx = CX + (Math.random() * 2 - 1) * 55; sk.wz = CZ + (Math.random() * 2 - 1) * 55;
          tx = sk.wx; tz = sk.wz;
        }
      } else if ((tx - sk.x) ** 2 + (tz - sk.z) ** 2 < 2.25) {
        sk.wx = CX + (Math.random() * 2 - 1) * 45; sk.wz = CZ + (Math.random() * 2 - 1) * 45;
        tx = sk.wx; tz = sk.wz;
      }
      if (speed > 0) {
        const dx = tx - sk.x, dz = tz - sk.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.15) {
          sk.yaw = Math.atan2(dx, dz);
          const step = Math.min(dist, speed * d);
          sk.x += (dx / dist) * step; sk.z += (dz / dist) * step;
        }
        sk.model.locomote(speed);
      } else sk.model.locomote(0);
      sk.model.object.position.set(sk.x, 0, sk.z);
      sk.model.object.rotation.y = sk.yaw;
      sk.model.update(d);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.open,
      roundLeft: this.roundLeft, spotsDone: this.spots.filter((q) => q.done).length,
      seekers: this.seekers.length, hiddenIdx: this.hiddenIdx, hideT: Math.round(this.hideT * 10) / 10,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.rings?.dispose(); this.rings = null;
    this.beams?.dispose(); this.beams = null;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).hideAndSeek;
  }
}
