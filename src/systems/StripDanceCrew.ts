/**
 * S3676 Neon Strip dance crew - the beat is the circle.
 * Pavement 12 m west of street x = 164 at 152, -396 (ground y 0, flat).
 * A dancer only steps while the beat drops, so you step on the drop, not
 * on the count. Auto-starts every 6 real minutes at 20:00-03:00, lasts
 * 60-90 s. Hold 1 s on a drop for PAY.petty; an off-beat step costs 10 s;
 * 6 beat steps bank PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 152, CZ = -396;
const CIRCLE_X = 152, CIRCLE_Z = -396, CIRCLE_R = 2.7;
const NEAR = 300, PED_NEAR = 120;
const NEED = 6, PENALTY_S = 10, REPEAT_S = 360, BPM = 90, DROP = 0.55;
const PINK = 0xff2fa8, CYAN = 0x22d8ff, WARM = 0xffe6b8;
const _c = new THREE.Color();

function tinted(g: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const geo = g.toNonIndexed();
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.setHex(color);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, color: number) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  parts.push(tinted(g, color));
}

function cyl(parts: THREE.BufferGeometry[], rTop: number, rBot: number, h: number, x: number, y: number, z: number, color: number) {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, 10);
  g.rotateZ(Math.PI / 2);
  g.translate(x, y, z);
  parts.push(tinted(g, color));
}

export class StripDanceCrew implements System {
  static anchor = { x: CX, z: CZ, r: 45 };

  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring!: InstHandle;
  private pips: InstHandle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff2fa8', size: 9 };
  private boardMat = mats.unique({ color: 0x111111, emissive: 0xff2fa8, emissiveIntensity: 1.6 });
  private myGeos: THREE.BufferGeometry[] = [];
  private dancers: CharacterModel[] = [];
  private dj: CharacterModel | null = null;
  private active = false;
  private timeLeft = 0;
  private steps = 0;
  private onBeat = false;
  private wasBeat = false;
  private beatAcc = 0;
  private nextAuto = 360;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).stripDanceCrew = this;
    this.group.name = 'strip-dance-crew';
    this.liveGroup.name = 'strip-dance-crew-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    this.build();
    // At rest: only the DANCE sign (below) and one ring (<= 3 m) on the pavement.
    this.ring = inst.add('ring', { x: CIRCLE_X, y: 0.06, z: CIRCLE_Z, scale: CIRCLE_R, color: PINK, owner: this.group });
    for (let i = 0; i < NEED; i++) {
      const a = (i / NEED) * Math.PI * 2 + 0.3;
      const h = inst.add('orb', { x: CIRCLE_X + Math.cos(a) * CIRCLE_R, y: 1.25, z: CIRCLE_Z + Math.sin(a) * CIRCLE_R, scale: 0.3, color: 0x333333, owner: this.liveGroup });
      this.pips.push(h);
    }
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 6.5, text: 'DANCE', color: PINK, rotY: Math.PI / 2 });
    props.add(this.liveGroup, 'lamp', { x: CX - 6.5, z: CZ - 6 });
    props.add(this.liveGroup, 'floodlight', { x: CX - 6.5, z: CZ + 6.5, rotY: Math.PI / 2 });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb8dd;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    for (let i = 0; i < 6; i++) {
      try {
        const a = (i / 6) * Math.PI * 2 + 0.4;
        const x = CIRCLE_X + Math.cos(a) * CIRCLE_R, z = CIRCLE_Z + Math.sin(a) * CIRCLE_R;
        const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
        m.applyLook(randomLook('beach', i % 2 === 1, () => 0.15 + i * 0.13));
        m.object.position.set(x, 0, z);
        m.object.rotation.y = Math.atan2(CIRCLE_X - x, CIRCLE_Z - z);
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.liveGroup.add(m.object);
        this.dancers.push(m);
      } catch { /* crew member missing: the circle still turns */ }
    }
    try {
      this.dj = new CharacterModel(MODELS.man);
      this.dj.applyLook(randomLook('gang', false, () => 0.42));
      this.dj.object.position.set(CX + 0.5, 0, CZ + 4.2);
      this.dj.object.rotation.y = Math.atan2(CIRCLE_X - (CX + 0.5), CIRCLE_Z - (CZ + 4.2));
      this.dj.whenReady.then(() => this.dj?.play('idle', 0)).catch(() => {});
      this.liveGroup.add(this.dj.object);
    } catch { this.dj = null; }
  }

  private build() {
    // One speaker stack, one merged mesh: plinth, twin cabs, horns, trim.
    const parts: THREE.BufferGeometry[] = [];
    const sx = CX + 0.5, sz = CZ + 4.2;
    box(parts, 1.6, 0.25, 1.4, sx, 0.12, sz, 0x181a1f);
    box(parts, 1.1, 1.5, 1.0, sx, 1.0, sz, 0x23262d);
    box(parts, 1.1, 1.5, 1.0, sx, 2.7, sz, 0x2b2f38);
    box(parts, 1.16, 0.1, 1.06, sx, 1.78, sz, PINK);
    box(parts, 1.16, 0.1, 1.06, sx, 3.48, sz, CYAN);
    cyl(parts, 0.34, 0.38, 0.16, sx + 0.52, 0.85, sz, 0x0c0d10);
    cyl(parts, 0.26, 0.3, 0.16, sx + 0.52, 1.3, sz, 0x0c0d10);
    cyl(parts, 0.34, 0.38, 0.16, sx + 0.52, 2.55, sz, 0x0c0d10);
    cyl(parts, 0.22, 0.26, 0.16, sx + 0.52, 3.05, sz, 0x0c0d10);
    box(parts, 0.08, 0.3, 0.5, sx + 0.54, 1.0, sz, WARM);
    box(parts, 0.08, 0.3, 0.5, sx + 0.54, 2.7, sz, WARM);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const merged = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      merged.castShadow = false;
      merged.receiveShadow = true;
      merged.matrixAutoUpdate = false;
      merged.updateMatrix();
      merged.userData.hero = true;
      this.liveGroup.add(merged);
    }
    const boardGeo = new THREE.BoxGeometry(0.06, 0.7, 1.0);
    this.myGeos.push(boardGeo);
    const board = new THREE.Mesh(boardGeo, this.boardMat);
    board.position.set(sx + 0.55, 1.85, sz);
    board.castShadow = false;
    this.liveGroup.add(board);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, steps: this.steps, onBeat: this.onBeat, timeLeft: Math.ceil(this.timeLeft), busy: this.busy() };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private inWindow(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 20 || h < 3;
  }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    this.active = true;
    this.liveGroup.visible = true;
    this.timeLeft = 60 + Math.floor(Math.random() * 31);
    this.steps = 0;
    this.beatAcc = 0;
    this.setPips();
    for (const m of this.dancers) try { m.play('dance', 0); } catch { /* clip not ready */ }
    if (this.dj) try { this.dj.play('dance', 0); } catch { /* clip not ready */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'strip-dance-crew', text: 'Neon Strip dance crew - step on the drop' });
    this.game.hud.toast('DANCE CREW', `${NEED} steps on the drop, ${Math.ceil(this.timeLeft)}s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.endRun(false, 'The set wound down'); }

  private setPips() {
    for (let i = 0; i < this.pips.length; i++) this.pips[i].setColor(i < this.steps ? PINK : 0x333333);
  }

  private endRun(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.liveGroup.visible = false;
    this.ring.set(CIRCLE_X, 0.06, CIRCLE_Z, CIRCLE_R);
    this.ring.setColor(PINK);
    this.onBeat = false;
    this.setHud('');
    for (const m of this.dancers) try { m.play('idle', 0); } catch { /* clip not ready */ }
    if (this.dj) try { this.dj.play('idle', 0); } catch { /* clip not ready */ }
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'Neon Strip dance crew set' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'strip-dance-crew', text: 'Dance crew set banked' });
      this.game.hud.toast('SET BANKED', `${NEED} steps on the drop - +${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'strip-dance-crew', text: why });
      this.game.hud.toast('SET OVER', why);
    }
  }

  private step() {
    if (!this.active) return;
    if (this.onBeat) {
      this.steps++;
      this.setPips();
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'Step on the drop' });
      this.game.hud.toast('ON THE DROP', `${this.steps} of ${NEED} - +${PAY.petty} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.steps >= NEED) this.endRun(true, '');
    } else {
      this.timeLeft -= PENALTY_S;
      this.game.hud.toast('OFF BEAT', `Step on the drop, not the count - -${PENALTY_S}s`);
      if (this.timeLeft <= 0) this.endRun(false, `Off-beat steps used up the set at ${this.steps} of ${NEED}`);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !camFar;
    if (camFar) { this.setHud(''); return; }

    if (!this.active && this.inWindow() && this.game.time >= this.nextAuto && !this.game.dead) {
      this.nextAuto = this.game.time + REPEAT_S;
      this.start();
    }

    // Beat check at 10 Hz only while live: 90 BPM, drop = first 55% of the beat.
    if (this.active) {
      this.beatAcc += d;
      if (this.beatAcc >= 0.1) {
        this.beatAcc = 0;
        const phase = (this.game.time * (BPM / 60)) % 1;
        this.onBeat = phase < DROP;
        if (this.onBeat && !this.wasBeat) {
          this.ring.setColor(PINK);
          this.boardMat.emissiveIntensity = 3.2;
          for (let i = 0; i < this.dancers.length; i++) {
            const m = this.dancers[i];
            m.object.rotation.y += 0.35;
          }
        }
      }
      if (!this.onBeat) {
        this.ring.setColor(0x2266ff);
        this.boardMat.emissiveIntensity = 1.1;
      }
      this.wasBeat = this.onBeat;
      this.timeLeft -= d;
      this.game.frameBlips.push(this.blip);
      if (this.timeLeft <= 0) { this.endRun(false, `Time ran out at ${this.steps} of ${NEED}`); return; }
    } else {
      this.onBeat = false;
      this.wasBeat = false;
    }

    const pedNear = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < PED_NEAR * PED_NEAR;
    if (this.active && pedNear) {
      for (const m of this.dancers) m.update(d);
      if (this.dj) this.dj.update(d);
    }

    const p = this.game.player?.position;
    if (!p || this.game.dead) { this.setHud(''); return; }
    const nearCircle = (p.x - CIRCLE_X) ** 2 + (p.z - CIRCLE_Z) ** 2 < 42.25;
    if (!nearCircle || this.game.player.vehicle) { this.setHud(''); return; }

    if (!this.active) {
      (this.game as any).interact?.offer({
        id: 'strip-dance-join', x: CIRCLE_X, y: 1, z: CIRCLE_Z, r: 6.5, priority: 8,
        label: `Join the dance crew - ${NEED} steps on the drop`,
        act: () => this.start(),
      });
      this.setHud(`DANCE CREW - ${NEED} STEPS ON THE DROP`);
      return;
    }
    (this.game as any).interact?.offer({
      id: 'strip-dance-step', x: CIRCLE_X, y: 1, z: CIRCLE_Z, r: 6.5, priority: 8, hold: 1,
      label: this.onBeat ? `Step - DROP - ${this.steps + 1}/${NEED}` : `Step - OFF BEAT - ${this.steps + 1}/${NEED}`,
      act: () => this.step(),
    });
    this.setHud(`${this.steps}/${NEED} ON THE DROP - ${Math.ceil(this.timeLeft)}s - ${this.onBeat ? 'DROP' : 'OFF BEAT'}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.dancers.length = 0;
    this.dj = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.boardMat.dispose();
    this.ring.remove();
    for (const h of this.pips) h.remove();
    this.pips.length = 0;
    this.hud?.remove();
    delete (this.game as any).stripDanceCrew;
  }
}
