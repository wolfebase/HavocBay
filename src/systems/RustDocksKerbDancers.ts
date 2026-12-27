/**
 * S3891 - Rust Docks kerb dancers: the crowd only parts while the beat drops.
 * On the pavement east of street x = -492 (centre -480, 140, ground y 0) four
 * dancers work a kerb floor and six crowd peds ring it. The crowd closes in
 * shut between beats and only parts - stepping back to open the floor - while
 * the beat drops, so a player steps through on the drop, never on a floor list.
 * Sets run 60-90 s, auto-start every 6 real minutes between 15:00 and 23:00.
 * One join offer, then a hold-1s step offer: landing the hold on a drop pays
 * PAY.petty, six steps pay PAY.job on top; a flat step costs 10 s off the floor.
 * At rest only the BEAT neon and one ring (scale 3) show; the stall, lamp and
 * floor rings live in liveGroup and are hidden on cleanup. All props sit on
 * the pavement (x >= -480), the road lanes stay free. Beat state is checked
 * 10 Hz, only while a set is live; update() skips work beyond 300 m.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from './Bank';

const CX = -480, CZ = 140;
const BEAT = 2;            // seconds per beat
const DROP = 1.2;          // seconds of each beat the crowd parts
const PERIOD = 360;        // auto-start every 6 real minutes
const NEAR = 300;
const ACCENT = 0xff3b8d;
const CLOSED_R = 2.3, OPEN_R = 3.7;
const DANCER_OFF: [number, number][] = [[-1.1, -1.1], [1.1, -1.1], [-1.1, 1.1], [1.1, 1.1]];
const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

export class RustDocksKerbDancers implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private folk: Crowd;
  private floorRings: InstBatch;
  private restRing: InstHandle;
  private lampMat = mats.unique({ color: 0x332211, emissive: ACCENT, emissiveIntensity: 0.6, roughness: 0.4 });
  private lampGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ff3b8d', size: 9 };
  private disposed = false;
  private live = false;
  private joined = false;
  private setStart = 0;
  private setDur = 75;
  private nextSetAt = 0;
  private steps = 0;
  private readyAt = 0;
  private beatAcc = 0;   // 10 Hz beat check, live only
  private hzAcc = 0;     // 1 Hz schedule / HUD check
  private dropping = false;
  private lastBeat = -1;

  constructor(private game: Game) {
    (game as any).rustDocksKerbDancers = this;
    this.nextSetAt = game.time + 6; // first set soon, so the spot is never empty on arrival
    this.group.name = 'rust-docks-kerb-dancers';
    this.group.add(this.liveGroup);
    this.liveGroup.name = 'rust-docks-kerb-dancers-live';
    this.liveGroup.visible = false;

    // Rest state: only the BEAT sign and one ring.
    props.add(this.group, 'neon', { x: CX + 1.5, y: 4.2, z: CZ - 2, rotY: -Math.PI / 2, text: 'BEAT', color: ACCENT });
    this.restRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: ACCENT, owner: this.group });

    // Live dressing: stall and lamp on the pavement, behind the floor.
    props.add(this.liveGroup, 'stall', { x: CX + 1.5, z: CZ - 4.5, rotY: -Math.PI / 2, text: 'BEAT', color: ACCENT });
    props.add(this.liveGroup, 'lamp', { x: CX + 2.5, z: CZ + 4.5 });
    this.buildBeatLamp();

    this.floorRings = inst.batch('ring', 2, { owner: this.liveGroup, color: ACCENT });
    this.placeFloorRing(0, CX, CZ, 3);
    this.placeFloorRing(1, CX - 1.6, CZ + 1.6, 1.3);

    // 4 dancers inside, 6 crowd peds on the ring.
    this.folk = crowd('casual', 10, { owner: this.liveGroup, act: 'dance' });
    for (let i = 0; i < 10; i++) { this.folk.setAt(i, CX, 0, CZ, 0); this.folk.setVisible(i, false); }
    for (let i = 0; i < 4; i++) this.folk.act(i, 'dance');
    for (let i = 4; i < 10; i++) this.folk.act(i, 'stand');

    game.gfx.scene.add(this.group);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb8d9;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less: dancing still works */ }
  }

  private buildBeatLamp() {
    const pole = new THREE.CylinderGeometry(0.07, 0.1, 3.2, 8);
    pole.translate(CX + 2.5, 1.6, CZ + 4.5);
    this.lampGeos.push(pole);
    const poleMesh = new THREE.Mesh(pole, mats.std({ color: 0x2e333d, roughness: 0.6, metalness: 0.5 }));
    poleMesh.castShadow = false; poleMesh.matrixAutoUpdate = false; poleMesh.updateMatrix();
    this.liveGroup.add(poleMesh);
    const head = new THREE.SphereGeometry(0.28, 12, 10);
    head.translate(CX + 2.5, 3.35, CZ + 4.5);
    this.lampGeos.push(head);
    const headMesh = new THREE.Mesh(head, this.lampMat);
    headMesh.castShadow = false; headMesh.matrixAutoUpdate = false; headMesh.updateMatrix();
    this.liveGroup.add(headMesh);
  }

  private placeFloorRing(i: number, x: number, z: number, scale: number) {
    _m.compose(_p.set(x, 0.05, z), _q.identity(), _s.set(scale, scale, scale));
    this.floorRings.setMatrixAt(i, _m);
    this.floorRings.setColorAt(i, _c.set(ACCENT));
  }

  start() { if (!this.disposed && !this.live) this.beginSet(); }
  stop() { if (this.live) this.endSet(); }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy() { return this.live; }

  private beginSet() {
    this.live = true;
    this.setStart = this.game.time;
    this.setDur = 60 + Math.random() * 30;
    this.steps = 0; this.joined = false; this.readyAt = 0;
    this.beatAcc = 0; this.dropping = false; this.lastBeat = -1;
    this.liveGroup.visible = true;
    this.restRing.setVisible(false);
    for (let i = 0; i < 10; i++) this.folk.setVisible(i, true);
    this.game.hud.toast('BEAT SET', 'The crowd parts only on the drop - join and step on it');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: _p.set(CX, 1, CZ) });
  }

  private endSet() {
    this.live = false;
    this.joined = false;
    this.nextSetAt = this.game.time + PERIOD;
    this.dropping = false;
    this.liveGroup.visible = false;
    this.restRing.setVisible(true);
    for (let i = 0; i < 10; i++) this.folk.setVisible(i, false);
    this.lampMat.emissiveIntensity = 0.6;
    this.setHud('');
  }

  private onDrop(elapsed: number): boolean {
    const phase = ((elapsed % BEAT) + BEAT) % BEAT;
    return phase < DROP;
  }

  private attempt() {
    if (!this.live || this.disposed) return;
    if (this.game.time < this.readyAt) return;
    const elapsed = this.game.time - this.setStart;
    if (this.onDrop(elapsed)) {
      this.steps++;
      this.readyAt = this.game.time + BEAT;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'kerb dancers on the drop' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: _p.set(CX, 1, CZ) });
      if (this.steps >= 6) {
        this.steps = 0;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'kerb dancers six drops' });
        this.game.hud.toast('SIX DROPS', `+${PAY.job} dollars bonus`);
      } else {
        this.game.hud.toast('ON THE DROP', `${this.steps}/6 drops - +${PAY.petty} dollars`);
      }
    } else {
      this.readyAt = this.game.time + 10;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _p.set(CX, 1, CZ) });
      this.game.hud.toast('FLAT STEP', 'Crowd was shut - 10 seconds off the floor');
    }
  }

  /** 10 Hz while live: part / close the crowd and put the dancers on the beat. */
  private beatTick(elapsed: number) {
    const drop = this.onDrop(elapsed);
    if (drop !== this.dropping) {
      this.dropping = drop;
      for (let i = 4; i < 10; i++) this.folk.act(i, drop ? 'cheer' : 'stand');
    }
    const beatIdx = Math.floor(elapsed / BEAT);
    const phase = ((elapsed % BEAT) + BEAT) % BEAT / BEAT;
    if (beatIdx !== this.lastBeat) {
      this.lastBeat = beatIdx;
      for (let i = 0; i < 4; i++) this.folk.beat(i, phase);
    }
    const r = drop ? OPEN_R : CLOSED_R;
    for (let i = 0; i < 4; i++) {
      const dx = DANCER_OFF[i][0], dz = DANCER_OFF[i][1];
      this.folk.setAt(i, CX + dx, 0, CZ + dz, Math.atan2(-dx, -dz));
      this.folk.beat(i, phase);
    }
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2 + 0.3;
      const dx = Math.sin(a) * r, dz = Math.cos(a) * r;
      this.folk.setAt(4 + k, CX + dx, 0, CZ + dz, Math.atan2(-dx, -dz));
    }
    this.lampMat.emissiveIntensity = drop ? 2.4 : 0.6;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    // 1 Hz: schedule (15:00-23:00, every 6 real minutes) and set expiry.
    this.hzAcc += d;
    if (this.hzAcc >= 1) {
      this.hzAcc = 0;
      const h = this.game.gfx.timeOfDay;
      if (!this.live && this.game.time >= this.nextSetAt && h >= 15 && h < 23) this.beginSet();
      if (this.live && this.game.time - this.setStart >= this.setDur) this.endSet();
    }
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    if (!this.live) { this.setHud(''); return; }

    // Beat check 10 Hz only while live.
    this.beatAcc += d;
    if (this.beatAcc >= 0.1) {
      this.beatAcc = 0;
      this.beatTick(this.game.time - this.setStart);
    }
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 900;
    if (!near) { this.setHud(''); return; }
    const elapsed = this.game.time - this.setStart;
    const wait = this.dropping ? 0 : BEAT - ((elapsed % BEAT) + BEAT) % BEAT;
    if (this.game.time < this.readyAt) {
      this.setHud(`FLAT STEP - ${Math.ceil(this.readyAt - this.game.time)}s off the floor`);
    } else if (!this.joined) {
      this.setHud('KERB DANCERS: join, then step on the drop');
    } else if (this.dropping) {
      this.setHud(`DROP NOW - hold to step, ${this.steps}/6`);
    } else {
      this.setHud(`Crowd shut - drop in ${wait.toFixed(1)}s, ${this.steps}/6`);
    }
    if (this.game.player.vehicle || this.game.dead) return;
    const inter = (this.game as any).interact;
    if (!inter || typeof inter.offer !== 'function') return;
    if (!this.joined) {
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        inter.offer({
          id: 'rust-docks-kerb-join', x: CX, y: 1, z: CZ, r: 6, priority: 4,
          label: 'Join the kerb dancers - step on the drop',
          act: () => { this.joined = true; this.game.hud.toast('ON THE FLOOR', 'Step only while the crowd parts'); },
        });
      }
    } else if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 25 && this.game.time >= this.readyAt) {
      inter.offer({
        id: 'rust-docks-kerb-step', x: CX, y: 1, z: CZ, r: 5, priority: 5, hold: 1,
        label: this.dropping ? `STEP NOW - ${this.steps}/6, +${PAY.petty} dollars` : `Step on the drop - ${this.steps}/6`,
        act: () => this.attempt(),
      });
    }
  }

  debug() {
    return {
      active: this.live,
      visible: this.group.visible,
      joined: this.joined,
      dropping: this.dropping,
      steps: this.steps,
      setLeft: this.live ? Math.max(0, Math.round(this.setDur - (this.game.time - this.setStart))) : 0,
      nextIn: this.live ? 0 : Math.max(0, Math.round(this.nextSetAt - this.game.time)),
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.folk.dispose();
    this.floorRings.dispose();
    this.restRing.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.lampGeos) g.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).rustDocksKerbDancers;
  }
}
