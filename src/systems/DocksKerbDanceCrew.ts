/**
 * S4060 Rust Docks Kerb Dance Crew - a dancer only steps while the beat drops on the kerb.
 * Pavement south of street z = -328 at (-460, -316), ground y 0. At rest only a
 * BEAT neon and one small ring. While a set is live a speaker stack, 6 dancers
 * and a DJ appear on the kerb. Dancers step only on the rising edge of the
 * drop; the player taps the one offer to step - on the drop scores, off the
 * drop costs 10 s of lockout. 6 good steps pay PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook, type LookKind } from '../entities/CharacterModel';

const CX = -460, CZ = -316;
const NEAR = 300;
const BPM = 120, BEAT = 60 / BPM, DROP_WINDOW = 0.22;
const NEED = 6, PENALTY_S = 10, JOIN_R = 7;
const AUTO_FIRST = 45, AUTO_EVERY = 360;

export class DocksKerbDanceCrew implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff3fa4', size: 9 };
  private active = false;
  private disposed = false;
  private dancers: CharacterModel[] = [];
  private dj: CharacterModel | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private farHidden = false;
  private ringShown = true;
  private ringScale = 2.8;
  private beatT = 0;
  private beatIdx = 0;
  private onDrop = false;
  private tickAcc = 0;
  private left = 0;
  private steps = 0;
  private joined = false;
  private penaltyT = 0;
  private nextAuto = 0;
  private onDeath = () => { if (!this.disposed) this.stop(); };

  constructor(private game: Game) {
    (game as any).docksKerbDanceCrew = this;
    this.nextAuto = game.time + AUTO_FIRST;
    this.group.name = 'docks-kerb-dance-crew';
    this.runGroup.name = 'docks-kerb-dance-crew-live';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.buildKit();
    this.buildCrew();
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 5.6, rotY: 0, text: 'BEAT', color: 0xff3fa4 });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.8, color: 0xff3fa4, owner: this.group });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', this.onDeath);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, dancers: this.dancers.length, beat: this.beatIdx, onDrop: this.onDrop, steps: this.steps, need: NEED, left: Math.ceil(this.left), hoursOpen: this.hoursOpen() };
  }

  private hoursOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 && h < 23; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private setRing(shown: boolean) {
    if (shown === this.ringShown) return;
    this.ringShown = shown; this.ring.setVisible(shown);
  }

  private setRingScale(s: number) {
    if (Math.abs(s - this.ringScale) < 0.01) return;
    this.ringScale = s; this.ring.set(CX, 0.05, CZ, s);
  }

  /** One speaker stack + DJ deck, merged into a single vertex-coloured mesh. */
  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const P = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => {
      g.translate(x, y, z);
      const t = g.toNonIndexed();
      const n = t.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      t.setAttribute('color', new THREE.BufferAttribute(a, 3));
      parts.push(t);
    };
    const sx = CX - 5.2, sz = CZ - 4.6;
    P(new THREE.BoxGeometry(1.3, 0.18, 1.0), 0x2a2a2e, sx, 0.09, sz);
    P(new THREE.BoxGeometry(1.15, 1.5, 0.85), 0x33333a, sx, 0.93, sz);
    P(new THREE.BoxGeometry(1.15, 1.1, 0.85), 0x3d3d46, sx, 2.25, sz);
    P(new THREE.CylinderGeometry(0.42, 0.42, 0.08, 18), 0x15151a, sx, 0.55, sz + 0.44);
    P(new THREE.CylinderGeometry(0.34, 0.34, 0.08, 18), 0x15151a, sx, 1.55, sz + 0.44);
    P(new THREE.CylinderGeometry(0.15, 0.15, 0.08, 12), 0x15151a, sx, 2.55, sz + 0.44);
    P(new THREE.CylinderGeometry(0.28, 0.28, 0.1, 16), 0xff3fa4, sx, 1.05, sz + 0.44);
    P(new THREE.BoxGeometry(1.2, 0.06, 0.9), 0xff3fa4, sx, 2.84, sz);
    P(new THREE.BoxGeometry(1.2, 0.06, 0.9), 0x35e0ff, sx, 0.24, sz);
    const dx = CX + 2.6, dz = CZ - 4.8;
    P(new THREE.BoxGeometry(2.2, 0.9, 0.8), 0x4a3b2c, dx, 0.45, dz);
    P(new THREE.BoxGeometry(2.0, 0.08, 0.64), 0x1c1c20, dx, 0.94, dz);
    P(new THREE.CylinderGeometry(0.18, 0.18, 0.05, 12), 0xc8cdd2, dx - 0.5, 1.0, dz);
    P(new THREE.CylinderGeometry(0.18, 0.18, 0.05, 12), 0xc8cdd2, dx + 0.5, 1.0, dz);
    P(new THREE.BoxGeometry(0.3, 0.3, 0.08), 0xff3fa4, dx, 1.1, dz + 0.36);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.15 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    props.add(this.runGroup, 'lamp', { x: CX + 5.6, z: CZ + 11.5, color: 0xffd23f });
    props.add(this.runGroup, 'floodlight', { x: CX - 5.2, z: CZ + 11.5, rotY: 0, color: 0xff3fa4 });
  }

  private makePed(model: string, kind: LookKind, female: boolean, seed: number, x: number, z: number): CharacterModel | null {
    try {
      const m = new CharacterModel(MODELS[model]);
      m.applyLook(randomLook(kind, female, () => seed));
      m.object.position.set(x, 0, z);
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip loading */ } }).catch(() => {});
      this.runGroup.add(m.object);
      return m;
    } catch { return null; }
  }

  private buildCrew() {
    const defs: Array<[string, LookKind, boolean, number, number, number]> = [
      ['woman', 'gang', true, 0.31, CX - 3.4, CZ - 1.6],
      ['man', 'casual', false, 0.47, CX - 1.4, CZ - 2.4],
      ['woman', 'beach', true, 0.63, CX + 0.6, CZ - 1.2],
      ['man', 'gang', false, 0.71, CX + 2.4, CZ - 2.2],
      ['woman', 'casual', true, 0.83, CX - 2.2, CZ + 0.6],
      ['man', 'beach', false, 0.91, CX + 1.2, CZ + 0.8],
    ];
    for (const d of defs) { const m = this.makePed(d[0], d[1], d[2], d[3], d[4], d[5]); if (m) this.dancers.push(m); }
    this.dj = this.makePed('man', 'worker', false, 0.53, CX + 2.6, CZ - 3.4);
    if (this.dj) this.dj.object.rotation.y = Math.PI;
    for (const m of this.dancers) m.object.rotation.y = Math.PI;
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.left = 60 + Math.random() * 30;
    this.steps = 0; this.joined = false; this.penaltyT = 0;
    this.beatT = 0; this.beatIdx = 0; this.onDrop = false; this.tickAcc = 0;
    this.runGroup.visible = true;
    this.setRing(true); this.setRingScale(2.8);
    this.game.bus.emit('mission', { kind: 'start', id: 'docks-kerb-dance-crew', text: 'Kerb dance crew - step on the drop' });
    this.game.hud.toast('KERB CREW!', `Step on the drop - ${NEED} steps pay ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  stop() { this.endSet(false); }

  private endSet(paid: boolean) {
    if (!this.active) return;
    this.active = false; this.onDrop = false; this.penaltyT = 0; this.joined = false; this.steps = 0;
    this.runGroup.visible = false;
    this.setRing(true); this.setRingScale(2.8);
    for (const m of this.dancers) { try { m.dance(0); } catch { /* gone */ } }
    if (this.dj) { try { this.dj.dance(0); } catch { /* gone */ } }
    this.setHud('');
    this.nextAuto = this.game.time + AUTO_EVERY;
    this.game.bus.emit('mission', { kind: paid ? 'pass' : 'fail', id: 'docks-kerb-dance-crew', text: paid ? '6 steps banked' : 'Set over' });
  }

  /** The one offer: join on first tap, then every tap is a step attempt. */
  private step() {
    if (!this.active || this.game.dead || this.game.player.vehicle) return;
    if (this.penaltyT > 0) return;
    if (!this.joined) {
      this.joined = true;
      this.game.hud.toast('ON THE KERB', `Step only while the beat drops - ${NEED} pay ${PAY.job} dollars`);
    }
    if (this.onDrop) {
      this.steps++;
      this.game.hud.toast('ON THE DROP', `${this.steps}/${NEED} steps`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
      if (this.steps >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'docks kerb dance crew six drops' });
        this.game.hud.toast('CROWD GOES WILD', `+${PAY.job} dollars - ${NEED} drops banked`);
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
        this.endSet(true);
      }
    } else {
      this.penaltyT = PENALTY_S;
      this.game.hud.toast('OFF BEAT', `Wrong moment - ${PENALTY_S} s off the kerb`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4 }); } catch { /* optional */ }
    }
  }

  private setDrop(on: boolean) {
    if (on === this.onDrop) return;
    this.onDrop = on;
    this.setRingScale(on ? 3.2 : 2.8);
    for (let i = 0; i < this.dancers.length; i++) {
      try { on ? this.dancers[i].dance(2 + (i % 3), BPM) : this.dancers[i].dance(0); } catch { /* loading */ }
    }
    if (this.dj) { try { on ? this.dj.dance(4, BPM) : this.dj.dance(0); } catch { /* loading */ } }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (!this.active && this.hoursOpen() && this.game.time >= this.nextAuto) this.start();
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    if (camD2 > NEAR * NEAR) {
      if (!this.farHidden) { this.farHidden = true; this.group.visible = false; }
      return;
    }
    if (this.farHidden) { this.farHidden = false; this.group.visible = true; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player?.position;
    if (!p || this.game.dead) { this.setHud(''); return; }
    if (!this.active) { this.setHud(''); return; }

    this.left -= d;
    if (this.left <= 0) { this.endSet(false); return; }
    if (this.penaltyT > 0) this.penaltyT -= d;
    this.game.frameBlips.push(this.blip);

    // Beat evaluated at 10 Hz only while live.
    this.tickAcc += d;
    while (this.tickAcc >= 0.1) {
      this.tickAcc -= 0.1;
      this.beatT += 0.1;
      if (this.beatT >= BEAT) { this.beatT -= BEAT; this.beatIdx++; this.setDrop(true); }
      else if (this.beatT > DROP_WINDOW) this.setDrop(false);
    }
    if (camD2 < 120 * 120) {
      for (const m of this.dancers) { try { m.update(d); } catch { /* loading */ } }
      if (this.dj) { try { this.dj.update(d); } catch { /* loading */ } }
    }
    const near = Math.hypot(p.x - CX, p.z - CZ) < JOIN_R;
    if (this.penaltyT > 0) this.setHud(`OFF BEAT - ${Math.ceil(this.penaltyT)} s off the kerb`);
    else if (near) this.setHud(this.joined ? `KERB CREW ${this.steps}/${NEED} - step on the drop` : `KERB CREW - ${NEED} drops pay ${PAY.job} dollars`);
    else this.setHud('');
    if (near && !this.game.player.vehicle && this.penaltyT <= 0) {
      (this.game as any).interact?.offer({
        id: 'docks-kerb-dance-step', x: CX, y: 1, z: CZ, r: JOIN_R, priority: 8,
        label: this.joined ? (this.onDrop ? `STEP! ${this.steps}/${NEED}` : `Step on the drop - ${this.steps}/${NEED}`) : `Join the kerb crew - ${NEED} drops pay ${PAY.job} dollars`,
        act: () => this.step(),
      });
    }
  }

  dispose() {
    this.disposed = true; this.active = false;
    for (const m of this.dancers) this.runGroup.remove(m.object);
    this.dancers.length = 0;
    if (this.dj) { this.runGroup.remove(this.dj.object); this.dj = null; }
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    for (const g of this.myGeos) g.dispose();
    this.hud?.remove();
    delete (this.game as any).docksKerbDanceCrew;
  }
}
