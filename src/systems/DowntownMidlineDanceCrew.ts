/**
 * S4036 Downtown midline dance crew - a dancer only steps while the beat drops on the circle.
 * Pavement west of street x = 0 at -12, 176 (ground y 0, flat). The beat is the
 * circle: dancers step only on the drop, so you step on the drop, not on the
 * count. Auto-starts every 6 real minutes at 18:00-23:00, lasts 60-90 s.
 * On-drop steps count; an off-drop step costs 10 s; 6 drop steps pay PAY.job.
 * At rest only the DANCE sign and one ring show; crowd and kit appear only
 * while a set is live, lanes stay free.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -12, CZ = 176;
const CIRCLE_R = 2.7;
const NEAR = 300, PED_NEAR = 120;
const NEED = 6, PENALTY_S = 10, REPEAT_S = 360, BPM = 120, DROP = 0.45;
const PINK = 0xff2d9a, CYAN = 0x22d8ff, BLUE = 0x2266ff, WARM = 0xffe6b8;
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

export class DowntownMidlineDanceCrew implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring!: InstHandle;
  private pips: InstHandle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff2d9a', size: 9 };
  private boardMat = mats.unique({ color: 0x111111, emissive: PINK, emissiveIntensity: 1.6 });
  private myGeos: THREE.BufferGeometry[] = [];
  private dancers: CharacterModel[] = [];
  private dj: CharacterModel | null = null;
  private speaker: THREE.Mesh | null = null;
  private active = false;
  private timeLeft = 0;
  private hits = 0;
  private onDrop = false;
  private wasDrop = false;
  private beatAcc = 0;
  private nextAuto = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).downtownMidlineDanceCrew = this;
    this.group.name = 'downtown-midline-dance-crew';
    this.liveGroup.name = 'downtown-midline-dance-crew-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: CIRCLE_R, color: PINK, owner: this.group });
    for (let i = 0; i < NEED; i++) {
      const a = (i / NEED) * Math.PI * 2 + 0.3;
      const h = inst.add('orb', { x: CX + Math.cos(a) * CIRCLE_R, y: 1.25, z: CZ + Math.sin(a) * CIRCLE_R, scale: 0.3, color: 0x333333, owner: this.liveGroup });
      this.pips.push(h);
    }
    // Rest kit: only the DANCE sign (ring above). Live kit appears with a set.
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 6.5, text: 'DANCE', color: PINK, rotY: Math.PI / 2 });
    props.add(this.liveGroup, 'lamp', { x: -17, z: CZ + 11 });
    props.add(this.liveGroup, 'floodlight', { x: -17, z: CZ + 7, rotY: Math.PI / 2 });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb8e0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    for (let i = 0; i < 6; i++) {
      try {
        const a = (i / 6) * Math.PI * 2 + 0.4;
        const x = CX + Math.cos(a) * CIRCLE_R, z = CZ + Math.sin(a) * CIRCLE_R;
        const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
        m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.13));
        m.object.position.set(x, 0, z);
        m.object.rotation.y = Math.atan2(CX - x, CZ - z);
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.liveGroup.add(m.object);
        this.dancers.push(m);
      } catch { /* crew member missing: the circle still turns */ }
    }
    try {
      this.dj = new CharacterModel(MODELS.man);
      this.dj.applyLook(randomLook('gang', false, () => 0.42));
      this.dj.object.position.set(-15.2, 0, 173.5);
      this.dj.object.rotation.y = Math.atan2(CX + 15.2, CZ - 173.5);
      this.dj.whenReady.then(() => this.dj?.play('idle', 0)).catch(() => {});
      this.liveGroup.add(this.dj.object);
    } catch { this.dj = null; }
  }

  private build() {
    // One speaker stack, one merged mesh: plinth, twin cabs, horns, trim.
    const parts: THREE.BufferGeometry[] = [];
    const sx = -16.5, sz = CZ - 3;
    box(parts, 1.6, 0.25, 1.4, sx, 0.12, sz, 0x181a1f);
    box(parts, 1.1, 1.5, 1.0, sx, 1.0, sz, 0x23262d);
    box(parts, 1.1, 1.5, 1.0, sx, 2.7, sz, 0x2b2f38);
    box(parts, 1.16, 0.1, 1.06, sx, 1.78, sz, PINK);
    box(parts, 1.16, 0.1, 1.06, sx, 3.48, sz, CYAN);
    cyl(parts, 0.34, 0.38, 0.16, sx + 0.52, 0.85, sz, 0x0c0d10);
    cyl(parts, 0.26, 0.3, 0.16, sx + 0.52, 1.3, sz, 0x0c0d10);
    cyl(parts, 0.34, 0.38, 0.16, sx + 0.52, 2.55, sz, 0x0c0d10);
    cyl(parts, 0.22, 0.26, 0.16, sx + 0.52, 3.05, sz, 0x0c0d10);
    box(parts, 0.08, 0.3, 0.5, sx + 0.52, 1.0, sz, WARM);
    box(parts, 0.08, 0.3, 0.5, sx + 0.52, 2.7, sz, WARM);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      this.speaker = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      this.speaker.castShadow = false;
      this.speaker.receiveShadow = true;
      this.speaker.userData.hero = true;
      this.liveGroup.add(this.speaker);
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
    return { active: this.active, visible: this.group.visible, hits: this.hits, onDrop: this.onDrop, timeLeft: Math.ceil(this.timeLeft), busy: this.busy() };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private inWindow(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 18 && h < 23;
  }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    this.active = true;
    this.nextAuto = this.game.time + REPEAT_S;
    this.timeLeft = 60 + Math.floor(Math.random() * 31);
    this.hits = 0;
    this.beatAcc = 0;
    this.onDrop = false;
    this.wasDrop = false;
    this.liveGroup.visible = true;
    this.setPips();
    for (const m of this.dancers) try { m.play('idle', 0); } catch { /* clip not ready */ }
    if (this.dj) try { this.dj.play('idle', 0); } catch { /* clip not ready */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-midline-dance-crew', text: 'Downtown midline dance crew - step on the drop' });
    this.game.hud.toast('DANCE CREW', `${NEED} steps on the drop, ${Math.ceil(this.timeLeft)}s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.endRun(false, 'The set wound down'); }

  private setPips() {
    for (let i = 0; i < this.pips.length; i++) this.pips[i].setColor(i < this.hits ? PINK : 0x333333);
  }

  private endRun(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.onDrop = false;
    this.liveGroup.visible = false;
    this.setHud('');
    for (const m of this.dancers) try { m.play('idle', 0); } catch { /* clip not ready */ }
    if (this.dj) try { this.dj.play('idle', 0); } catch { /* clip not ready */ }
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'Downtown midline dance crew set' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-midline-dance-crew', text: 'Dance crew set banked' });
      this.game.hud.toast('SET BANKED', `${NEED} steps on the drop - +${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-midline-dance-crew', text: why });
      this.game.hud.toast('SET OVER', why);
    }
  }

  private step() {
    if (!this.active) return;
    if (this.onDrop) {
      this.hits++;
      this.setPips();
      this.game.hud.toast('ON THE DROP', `${this.hits} of ${NEED} - step on the drop`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.hits >= NEED) this.endRun(true, '');
    } else {
      this.timeLeft -= PENALTY_S;
      this.game.hud.toast('OFF THE DROP', `Step on the drop, not the gap - -${PENALTY_S}s`);
      if (this.timeLeft <= 0) this.endRun(false, `Off-drop steps used up the set at ${this.hits} of ${NEED}`);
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
      this.start();
    }

    // Beat check at 10 Hz only while live: 120 BPM, drop = first 45% of the beat.
    // Dancers only step on the rising edge of the drop, never between drops.
    if (this.active) {
      this.beatAcc += d;
      if (this.beatAcc >= 0.1) {
        this.beatAcc = 0;
        const phase = (this.game.time * (BPM / 60)) % 1;
        this.onDrop = phase < DROP;
        if (this.onDrop && !this.wasDrop) {
          this.ring.setColor(PINK);
          this.boardMat.emissiveIntensity = 3.2;
          if (this.speaker) this.speaker.scale.set(1.06, 1.03, 1.06);
          for (let i = 0; i < this.dancers.length; i++) {
            const m = this.dancers[i];
            m.object.rotation.y += 0.35;
            m.object.position.y = 0.12;
            try { m.play('dance', 0); } catch { /* clip not ready */ }
          }
          if (this.dj) try { this.dj.play('dance', 0); } catch { /* clip not ready */ }
          if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < PED_NEAR * PED_NEAR) {
            (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
          }
        } else if (!this.onDrop) {
          this.ring.setColor(BLUE);
          this.boardMat.emissiveIntensity = 1.1;
          if (this.speaker) this.speaker.scale.set(1, 1, 1);
          for (const m of this.dancers) { m.object.position.y = 0; try { m.play('idle', 0); } catch { /* clip not ready */ } }
          if (this.dj) try { this.dj.play('idle', 0); } catch { /* clip not ready */ }
        }
      }
      this.wasDrop = this.onDrop;
      this.timeLeft -= d;
      this.game.frameBlips.push(this.blip);
      if (this.timeLeft <= 0) { this.endRun(false, `Time ran out at ${this.hits} of ${NEED}`); return; }
    } else {
      this.onDrop = false;
      this.wasDrop = false;
      this.boardMat.emissiveIntensity = 1.4 + Math.sin(this.game.time * 3) * 0.5;
    }

    if (this.active && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < PED_NEAR * PED_NEAR) {
      for (const m of this.dancers) m.update(d);
      if (this.dj) this.dj.update(d);
    }

    const p = this.game.player?.position;
    if (!p || this.game.dead) { this.setHud(''); return; }
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 >= 42.25 || this.game.player.vehicle) { this.setHud(''); return; }

    if (!this.active) {
      (this.game as any).interact?.offer({
        id: 'downtown-midline-dance-join', x: CX, y: 1, z: CZ, r: 6.5, priority: 8,
        label: `Join the dance crew - ${NEED} steps on the drop`,
        act: () => this.start(),
      });
      this.setHud(`DANCE CREW - ${NEED} STEPS ON THE DROP`);
      return;
    }
    (this.game as any).interact?.offer({
      id: 'downtown-midline-dance-step', x: CX, y: 1, z: CZ, r: 6.5, priority: 8,
      label: this.onDrop ? `Step - DROP - ${this.hits + 1}/${NEED}` : `Step - OFF DROP - ${this.hits + 1}/${NEED}`,
      act: () => this.step(),
    });
    this.setHud(`${this.hits}/${NEED} ON THE DROP - ${Math.ceil(this.timeLeft)}s - ${this.onDrop ? 'DROP' : 'GAP'}`);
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
    delete (this.game as any).downtownMidlineDanceCrew;
  }
}
