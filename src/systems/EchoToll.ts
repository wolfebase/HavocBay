import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { keyHint } from '../ui/KeyHint';

const CX = 264, CZ = -662, GY = 0.2, NEAR = 300;
const SESSION = 240, OPEN_H = 10, CLOSE_H = 20, MAX_PASS = 4, SEQ_LEN = 3;
const PILLAR_COLS = [0xffd23f, 0x35e0ff, 0xff5a7a, 0x7Cff6a];
const PILLAR_NAMES = ['Amber', 'Cyan', 'Rose', 'Leaf'];
const PILLAR_X = [CX - 10, CX + 10, CX - 10, CX + 10];
const PILLAR_Z = [CZ - 10, CZ - 10, CZ + 10, CZ + 10];
const _col = new THREE.Color();
const PILLAR_SND = ['click_001.ogg', 'click_002.ogg', 'click_003.ogg', 'click_004.ogg'];

type Phase = 'idle' | 'awaitShout' | 'showing' | 'repeat' | 'done';

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class EchoToll implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private phase: Phase = 'idle';
  private timeLeft = 0;
  private order: number[] = [];
  private progress = 0;
  private passes = 0;
  private mistakes = 0;
  private sel = 0;
  private lastAxis = 0;
  private showIdx = 0;
  private showT = 0;
  private lit = -1; // pillar currently glowing in playback
  private pulse = 0;
  private doneT = 0;
  private rings!: InstBatch;
  private orbs: InstHandle[] = [];
  private beams: InstHandle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };

  constructor(private game: Game) {
    (game as any).echoToll = this;
    this.group.name = 'echo-toll';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, ry = 0) => {
      const gg = g.toNonIndexed();
      if (ry) gg.rotateY(ry);
      gg.translate(x, y, z);
      parts.push(tint(gg, hex));
    };
    for (let i = 0; i < 4; i++) {
      const x = PILLAR_X[i], z = PILLAR_Z[i];
      push(new THREE.BoxGeometry(2.2, 0.5, 2.2), x, GY + 0.25, z, 0x5a5f66);
      push(new THREE.CylinderGeometry(0.55, 0.85, 5.2, 8), x, GY + 3.1, z, 0x9aa1ab);
      push(new THREE.BoxGeometry(1.5, 0.45, 1.5), x, GY + 5.85, z, 0x6b7280);
      push(new THREE.BoxGeometry(1.7, 0.25, 1.7), x, GY + 6.15, z, PILLAR_COLS[i]);
      push(new THREE.BoxGeometry(0.3, 1.1, 0.3), x - 0.95, GY + 3.1, z + 0.95, 0x3a3f46);
      push(new THREE.BoxGeometry(0.3, 1.1, 0.3), x + 0.95, GY + 3.1, z - 0.95, 0x3a3f46);
    }
    // Toll hut in wood at the west side of the track, with a barrier across it.
    const hutX = CX - 12, hutZ = CZ + 12;
    push(new THREE.BoxGeometry(4.2, 2.6, 3.2), hutX, GY + 1.3, hutZ, 0x8a6a48);
    push(new THREE.BoxGeometry(4.9, 0.28, 3.9), hutX, GY + 2.74, hutZ, 0x4a3d2e);
    push(new THREE.BoxGeometry(0.95, 2.0, 0.16), hutX - 0.9, GY + 1.0, hutZ + 1.62, 0x3a2c1c);
    push(new THREE.BoxGeometry(0.85, 0.85, 0.16), hutX + 0.9, GY + 1.65, hutZ + 1.62, 0xc9c2a8);
    push(new THREE.BoxGeometry(0.18, 1.15, 0.18), CX - 1.8, GY + 0.58, CZ + 12, 0x6b4a2e);
    push(new THREE.BoxGeometry(0.18, 1.15, 0.18), CX + 1.8, GY + 0.58, CZ + 12, 0x6b4a2e);
    push(new THREE.BoxGeometry(4.3, 0.18, 0.18), CX, GY + 1.08, CZ + 12, 0x7a5f42);
    push(new THREE.BoxGeometry(4.3, 0.18, 0.18), CX, GY + 0.55, CZ + 12, 0x7a5f42);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'sign', { x: CX - 12, y: GY, z: CZ + 10, rotY: 0, text: 'ECHO TOLL', color: 0x9a8a6a });
    props.add(this.group, 'crates', { x: CX + 14, y: GY, z: CZ + 13, rotY: 0.3, color: 0x8a6a40 });
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(3.2, 3.2, 3.2) });
    const m = new THREE.Matrix4();
    for (let i = 0; i < 4; i++) {
      m.makeTranslation(PILLAR_X[i], GY + 0.06, PILLAR_Z[i]);
      this.rings.setMatrixAt(i, m);
      this.rings.setColorAt(i, _col.setHex(PILLAR_COLS[i]));
      this.orbs.push(inst.add('orb', { x: PILLAR_X[i], y: GY + 7.0, z: PILLAR_Z[i], scale: 0.55, color: PILLAR_COLS[i], owner: this.group }));
      this.beams.push(inst.add('beam', { x: PILLAR_X[i], y: GY + 6.4, z: PILLAR_Z[i], sx: 1.6, sy: 5, sz: 1.6, color: PILLAR_COLS[i], owner: this.group, visible: false }));
    }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private shout(): void {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.7, position: new THREE.Vector3(CX, 2, CZ) });
    this.order = [];
    while (this.order.length < SEQ_LEN) {
      const v = (Math.random() * 4) | 0;
      if (this.order[this.order.length - 1] !== v) this.order.push(v);
    }
    this.progress = 0;
    this.phase = 'showing';
    this.showIdx = 0;
    this.showT = 0.45;
    this.game.hud.toast('ECHO TOLL', 'Listen - the pillars answer!');
  }

  private attempt(i: number): void {
    if (this.phase !== 'repeat' || this.disposed) return;
    if (i === this.order[this.progress]) {
      this.progress++;
      this.playPillar(i, true);
      if (this.progress >= this.order.length) this.completePass();
    } else {
      this.mistakes++;
      const lost = takeUpTo(this.game, PAY.petty, 'echo toll fine');
      this.game.hud.toast('WRONG PILLAR', lost > 0 ? `-${lost} dollars - new echo` : 'New echo coming');
      this.playPillar(i, false);
      this.shout();
    }
  }

  private completePass(): void {
    this.passes++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'echo toll pass' });
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'echo-toll' });
    if (this.passes >= MAX_PASS) { this.finish(true); return; }
    this.game.hud.toast('TOLL PASSED', `+${PAY.petty} dollars - ${this.passes}/${MAX_PASS} passes`);
    this.phase = 'awaitShout';
    this.lit = -1;
  }

  private finish(ok: boolean): void {
    this.phase = 'done';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'echo toll - four passes' });
      if (this.mistakes === 0) this.game.bus.emit('cash', { amount: PAY.score, reason: 'echo toll - flawless' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'echo-toll' });
      this.game.hud.toast('TOLL CLEARED', this.mistakes === 0 ? `+${PAY.job + PAY.score} dollars - flawless!` : `+${PAY.job} dollars - all four passes`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 2, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'echo-toll' });
      this.game.hud.toast('TOLL CLOSED', 'Time is up');
    }
    this.timeLeft = 0;
    this.doneT = 3;
  }

  private stop(): void {
    if (this.phase === 'idle') return;
    this.phase = 'idle';
    this.lit = -1;
    this.setHud('');
  }

  private playPillar(i: number, good: boolean): void {
    (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${PILLAR_SND[i]}`, { volume: good ? 0.65 : 0.4, position: new THREE.Vector3(PILLAR_X[i], 4, PILLAR_Z[i]) });
    this.lit = i;
    this.pulse = 1;
  }

  private start(): void {
    if (this.phase !== 'idle' || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'echo toll entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.passes = 0; this.mistakes = 0; this.sel = 0; this.progress = 0;
    this.timeLeft = SESSION;
    this.phase = 'awaitShout';
    this.game.bus.emit('mission', { kind: 'start', id: 'echo-toll', text: 'Echo toll - shout and repeat the pillars' });
    this.game.hud.toast('ECHO TOLL', `${keyHint('E', true)} to shout at the pillars`);
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.phase !== 'idle'; }

  update(dt: number): void {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 20 * 20;
    if (nearPlayer && !this.game.player.vehicle && !this.game.dead) this.game.frameBlips.push(this.blip);

    if (this.phase === 'idle') {
      if (nearPlayer && this.open()) {
        (this.game as any).interact?.offer({
          id: 'echo-toll-entry', x: CX - 12, y: 1, z: CZ + 12, r: 6, priority: 4,
          label: `Echo Toll - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
      }
      this.setHud('');
      this.lit = -1;
      return;
    }

    if (this.phase === 'done') { this.doneT -= dt; this.setHud(''); if (this.doneT <= 0) this.phase = 'idle'; return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    if (this.game.dead) { this.stop(); return; }

    if (this.phase === 'awaitShout') {
      if (nearPlayer) {
        (this.game as any).interact?.offer({
          id: 'echo-toll-shout', x: CX, y: 1, z: CZ, r: 13, priority: 5, hold: 0.6,
          label: 'Hold to shout - pillars will echo back', act: () => this.shout(),
        });
      }
      this.setHud(`ECHO TOLL  ${this.passes}/${MAX_PASS} passes - ${Math.ceil(this.timeLeft)}s left`);
    } else if (this.phase === 'showing') {
      this.showT -= dt;
      if (this.showT <= 0) {
        if (this.showIdx < this.order.length) {
          this.playPillar(this.order[this.showIdx], true);
          this.showIdx++;
          this.showT = 0.95;
        } else {
          this.phase = 'repeat';
          this.sel = this.order[0];
          this.setHud(`ECHO TOLL - repeat it: ${this.progress + 1}/${this.order.length}`);
        }
      }
      this.setHud(`ECHO TOLL - listening... ${Math.ceil(this.timeLeft)}s left`);
    } else if (this.phase === 'repeat') {
      const ax = this.game.input?.axis('KeyA', 'KeyD') ?? 0;
      if ((ax < -0.5 && this.lastAxis >= -0.5) || (ax > 0.5 && this.lastAxis <= 0.5)) {
        this.sel = (this.sel + (ax > 0 ? 1 : 3)) % 4;
        this.pulse = 1;
      }
      this.lastAxis = ax;
      for (let i = 0; i < 4; i++) {
        (this.game as any).interact?.offer({
          id: `echo-toll-pillar-${i}`, x: PILLAR_X[i], y: 1, z: PILLAR_Z[i], r: 6, priority: 5 + (i === this.sel ? 1 : 0), hold: 0.5,
          label: `${PILLAR_NAMES[i]} pillar - hold to shout it${i === this.sel ? ' (selected)' : ''}`,
          act: () => this.attempt(i),
        });
      }
      this.setHud(`ECHO TOLL - ${PILLAR_NAMES[this.sel]} pillar  ${this.progress + 1}/${this.order.length} - ${Math.ceil(this.timeLeft)}s`);
    } else {
      this.setHud('');
    }

    // Pulse the lit / selected pillar. Only touch handles on change-ish frames via pulse decay.
    if (this.lit >= 0 || this.phase === 'repeat') {
      this.pulse = Math.max(0, this.pulse - dt * 2.2);
      for (let i = 0; i < 4; i++) {
        const active = i === this.lit || (this.phase === 'repeat' && i === this.sel);
        const s = 0.55 + (active ? 0.35 + this.pulse * 0.55 : 0.15);
        this.orbs[i].set(PILLAR_X[i], GY + 7.0, PILLAR_Z[i], s);
        this.beams[i].setVisible(active && this.pulse > 0.15);
        this.rings.setColorAt(i, _col.setHex(active ? PILLAR_COLS[i] : 0x888888));
      }
      this.rings.instanceColor.needsUpdate = true;
    }
  }

  debug() {
    return { active: this.phase !== 'idle', visible: this.group.visible, phase: this.phase, passes: this.passes, progress: this.progress, selected: this.sel, timeLeft: Math.round(this.timeLeft) };
  }

  dispose(): void {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !m.geometry.userData.shared) m.geometry.dispose(); });
    this.rings?.dispose();
    for (const h of this.orbs) h.remove();
    for (const h of this.beams) h.remove();
    this.hud?.remove();
    delete (this.game as any).echoToll;
  }
}
