// WindowWashHang - Middle Wash: the hanging board is the balance. Wind tips it; lean (A/D or
// stick) and your weight over the middle to centre it, then tap to wash. A tilted wash costs 10 s.
// Show spot: [-79, 2, -205, 21, -94, 2, -205]
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -94, CZ = -205;
const NEAR = 300;
const DURATION = 150;
const GOAL = 6;
const CENTRE = 1.6; // degrees: wash only counts inside this
const REACH = 6;
const UI = '/assets/audio/kenney-interface-sounds/';
const WALL_X = -92.6; // glass pane face, east side of the pavement
const PANE_Z: number[] = [];
for (let i = 0; i < GOAL; i++) PANE_Z.push(CZ - 4 + i * 1.6);

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) c.toArray(a, i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class WindowWashHang implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private board = new THREE.Group(); // pivot at the crossbeam; tilts with the balance
  private streaks!: InstBatch;
  private ring!: InstHandle;
  private lampMat: THREE.MeshStandardMaterial;
  private cleaner: CharacterModel;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastRingColor = 0xffd23f;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9, job: true };
  private disposed = false;
  private live = false;
  private endAt = 0;
  private angle = 0; // degrees, + = east (street) end low
  private vel = 0; // degrees per second
  private done = 0;

  constructor(private game: Game) {
    (game as any).windowWashHang = this;
    this.group.name = 'window-wash-hang';
    this.game.gfx.scene.add(this.group);
    this.lampMat = mats.unique({ color: 0xfff4d6, emissive: 0xfff2cc, emissiveIntensity: 1.6, roughness: 0.4 });
    this.buildStatic();
    this.buildBoard();
    props.add(this.group, 'neon', { x: WALL_X + 0.4, y: 4.2, z: CZ, rotY: Math.PI / 2, text: 'WASH', color: 0xfff2cc });
    props.add(this.group, 'stall', { x: -98.5, z: -211, rotY: Math.PI / 2, text: 'WASH', color: 0x2f8fdb });
    props.add(this.group, 'lamp', { x: -99.5, z: -199.5 });
    props.add(this.group, 'floodlight', { x: -98.5, z: -199.5, rotY: Math.PI / 2 });
    props.add(this.group, 'crates', { x: -99, z: -201.5, rotY: 0.3 });
    this.streaks = inst.batch('box', GOAL, { owner: this.group, base: new THREE.Matrix4().makeScale(0.12, 4.4, 0.55) });
    this.streaks.visible = false;
    for (let i = 0; i < GOAL; i++) _m.makeTranslation(WALL_X + 0.2, 7, PANE_Z[i]), this.streaks.setMatrixAt(i, _m);
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.cleaner = new CharacterModel(MODELS.man);
    this.cleaner.applyLook(randomLook('worker', false, () => 0.31));
    this.cleaner.object.position.set(0, -1.49, 0);
    this.cleaner.object.rotation.y = Math.PI / 2;
    this.cleaner.whenReady.then(() => this.cleaner.play('idle', 0)).catch(() => {});
    this.board.add(this.cleaner.object);
    this.board.position.set(CX, 8.6, CZ);
    this.board.visible = false;
    this.group.add(this.board);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildStatic() {
    const p: THREE.BufferGeometry[] = [];
    const STEEL = 0x5a6672, DARK = 0x39424a, AMBER = 0xf2b705, FOOT = 0x8d8a82;
    // steel A-frame rig on the pavement, crossbeam over the glass pane
    p.push(part(new THREE.BoxGeometry(0.35, 9, 0.35), STEEL, -99.5, 4.5, CZ));
    p.push(part(new THREE.BoxGeometry(0.35, 9, 0.35), STEEL, -92.8, 4.5, CZ));
    p.push(part(new THREE.BoxGeometry(7.2, 0.4, 0.4), DARK, -96.15, 8.8, CZ));
    p.push(part(new THREE.BoxGeometry(7.2, 0.14, 0.14), AMBER, -96.15, 8.48, CZ));
    p.push(part(new THREE.BoxGeometry(0.18, 0.18, 0.18), FOOT, -99.5, 0.15, CZ));
    p.push(part(new THREE.BoxGeometry(0.18, 0.18, 0.18), FOOT, -92.8, 0.15, CZ));
    p.push(part(new THREE.BoxGeometry(4.6, 0.22, 0.22), STEEL, -98.4, 6.9, CZ, 0, 0, 0.72));
    p.push(part(new THREE.BoxGeometry(4.6, 0.22, 0.22), STEEL, -93.9, 6.9, CZ, 0, 0, -0.72));
    // frame for the one glass pane
    p.push(part(new THREE.BoxGeometry(0.2, 0.3, 9.4), DARK, WALL_X, 9.6, CZ));
    p.push(part(new THREE.BoxGeometry(0.2, 0.3, 9.4), DARK, WALL_X, 4.4, CZ));
    p.push(part(new THREE.BoxGeometry(0.2, 5.4, 0.25), DARK, WALL_X, 7, CZ - 4.6));
    p.push(part(new THREE.BoxGeometry(0.2, 5.4, 0.25), DARK, WALL_X, 7, CZ + 4.6));
    p.push(part(new THREE.BoxGeometry(1, 0.6, 9.4), FOOT, WALL_X, 0.3, CZ));
    const geo = mergeGeometries(p, false); p.forEach((g) => g.dispose());
    if (geo) {
      const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.4 }));
      m.name = 'window-wash-rig'; m.castShadow = false; m.receiveShadow = true;
      this.group.add(m);
    }
    const glass = new THREE.Mesh(new THREE.BoxGeometry(0.08, 5, 9), mats.std({ color: 0x5e93a8, roughness: 0.15, metalness: 0.55, transparent: true, opacity: 0.85 }));
    glass.position.set(WALL_X + 0.06, 7, CZ); glass.name = 'window-wash-glass'; glass.castShadow = false;
    this.group.add(glass);
  }

  private buildBoard() {
    const p: THREE.BufferGeometry[] = [];
    const YEL = 0xf2b705, STEEL = 0x5a6672, BLUE = 0x2f8fdb, DARK = 0x2a3138;
    // hanging board rail: rail, deck, hangers, hose coil and bucket, all one merged mesh
    p.push(part(new THREE.BoxGeometry(6.4, 0.18, 0.18), STEEL, 0, -0.1, 0));
    p.push(part(new THREE.BoxGeometry(6, 0.22, 2.4), YEL, 0, -1.6, 0));
    p.push(part(new THREE.BoxGeometry(6, 0.06, 0.06), STEEL, 0, -1.02, 1.15));
    p.push(part(new THREE.BoxGeometry(6, 0.06, 0.06), STEEL, 0, -1.02, -1.15));
    for (const sx of [-2.9, 2.9]) for (const sz of [-1.15, 1.15]) p.push(part(new THREE.BoxGeometry(0.08, 0.6, 0.08), STEEL, sx, -1.3, sz));
    p.push(part(new THREE.CylinderGeometry(0.03, 0.03, 1.6, 6), DARK, -2.6, -0.8, 0));
    p.push(part(new THREE.CylinderGeometry(0.03, 0.03, 1.6, 6), DARK, 2.6, -0.8, 0));
    p.push(part(new THREE.BoxGeometry(0.5, 0.42, 0.5), BLUE, -1.5, -1.28, 0.6));
    p.push(part(new THREE.BoxGeometry(0.1, 0.5, 0.9), DARK, 1.2, -1.0, 0));
    const geo = mergeGeometries(p, false); p.forEach((g) => g.dispose());
    if (geo) {
      const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.3 }));
      m.name = 'window-wash-board'; m.castShadow = false;
      this.board.add(m);
    }
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.12, 0.7), this.lampMat);
    lamp.position.set(0.4, -1.45, -0.6); lamp.name = 'window-wash-lamp'; lamp.castShadow = false;
    this.board.add(lamp);
  }

  start() {
    if (this.disposed || this.live) return;
    this.live = true;
    this.endAt = this.game.time + DURATION;
    this.angle = 0; this.vel = 0; this.done = 0;
    this.board.visible = true;
    this.streaks.visible = true;
    for (let i = 0; i < GOAL; i++) this.streaks.setColorAt(i, _c.setHex(0xd8c98a));
    this.game.bus.emit('mission', { kind: 'start', id: 'window-wash-hang', text: 'Middle Wash: keep the board centred, then wash' });
    this.game.hud.toast('MIDDLE WASH', 'Lean A/D to centre the board, tap only while it is centred');
    this.sound(UI + 'bong_001.ogg', 0.6);
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.board.visible = false;
    this.streaks.visible = false;
    this.setHud('');
  }

  busy() { return this.live; }

  private sound(path: string, vol: number) {
    (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, 2, CZ) });
  }

  private centred(): boolean { return Math.abs(this.angle) <= CENTRE; }

  private wash() {
    if (!this.live || this.done >= GOAL) return;
    if (this.centred()) {
      this.streaks.setColorAt(this.done, _c.setHex(0x7fe8ff));
      this.done++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'middle wash pane' });
      this.sound(UI + 'confirmation_001.ogg', 0.55);
      if (this.done >= GOAL) {
        this.live = false;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'middle wash complete' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'window-wash-hang' });
        this.game.hud.toast('WASH BANKED', `All ${GOAL} panes centred - +${PAY.job} dollars bonus`);
        this.board.visible = false; this.streaks.visible = false;
        this.setHud('');
      } else {
        this.game.hud.toast(`PANE ${this.done}/${GOAL} CENTRED`, `+${PAY.petty} dollars - keep it over the middle`);
      }
    } else {
      this.endAt -= 10;
      this.game.hud.toast('TILTED WASH!', 'The board was not centred - 10 seconds lost');
      this.sound(UI + 'drop_002.ogg', 0.7);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dcx = cam.x - CX, dcz = cam.z - CZ;
    this.group.visible = dcx * dcx + dcz * dcz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < REACH * REACH;
    if (this.live) {
      if (this.game.dead || this.game.player.vehicle) { this.stop(); return; }
      const left = Math.max(0, Math.ceil(this.endAt - this.game.time));
      if (this.endAt <= this.game.time) {
        if (this.done >= 2) {
          this.game.bus.emit('mission', { kind: 'pass', id: 'window-wash-hang' });
          this.game.hud.toast('WASH BANKED', `${this.done}/${GOAL} panes - the crew pays up`);
        } else {
          this.game.bus.emit('mission', { kind: 'fail', id: 'window-wash-hang' });
          this.game.hud.toast('WASH FAILED', `Fewer than 2 panes in ${DURATION}s`);
        }
        this.live = false; this.board.visible = false; this.streaks.visible = false;
        this.setHud('');
        return;
      }
      // balance: wind gusts tip the board; lean (A/D, stick) and weight position correct it
      let wind = 0;
      try { const w = (this.game as any).weather?.wind; if (w) wind = Math.hypot(w.x ?? 0, w.z ?? 0); } catch { /* no weather */ }
      this.vel += (Math.sin(this.game.time * 0.55) * 2.6 + Math.sin(this.game.time * 1.7) * 1.2 + Math.min(1.5, wind * 0.2)) * d;
      if (nearPlayer) {
        this.vel += this.game.input.axis('KeyA', 'KeyD') * 16 * d;
        this.vel += (p.x - CX) * 0.5 * d;
      }
      this.vel *= 1 - 0.7 * d;
      this.angle += this.vel * d;
      if (this.angle > 12) { this.angle = 12; this.vel *= -0.3; }
      else if (this.angle < -12) { this.angle = -12; this.vel *= -0.3; }
      this.board.rotation.z = -(this.angle * Math.PI) / 180;
      this.lampMat.emissiveIntensity = this.centred() ? 2.4 : 1.1 + Math.abs(this.angle) * 0.08;
      const rc = this.centred() ? 0x3cdc5a : 0xffd23f;
      if (rc !== this.lastRingColor) { this.lastRingColor = rc; this.ring.setColor(rc); }
      if (dcx * dcx + dcz * dcz < 14400) this.cleaner.update(d);
      this.game.frameBlips.push(this.blip);
      this.setHud(`WASH ${this.done}/${GOAL} - ${this.centred() ? 'CENTRED - tap to wash' : 'tilt ' + this.angle.toFixed(1) + ' - lean A/D'} - ${left}s`);
      if (!this.game.player.vehicle) {
        (this.game as any).interact?.offer({
          id: 'window-wash-wash', x: CX, y: 1, z: CZ, r: REACH, priority: 4,
          label: this.centred() ? `Wash pane ${this.done + 1}/${GOAL} - ${PAY.petty} dollars` : `Wash pane (tilted - costs 10s)`,
          act: () => this.wash(),
        });
      }
    } else {
      this.lampMat.emissiveIntensity = 1.4;
      if (this.lastRingColor !== 0xffd23f) { this.lastRingColor = 0xffd23f; this.ring.setColor(0xffd23f); }
      this.setHud(nearPlayer && !this.game.player.vehicle ? 'MIDDLE WASH - tap to start a 150s shift' : '');
      if (nearPlayer && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'window-wash-start', x: CX, y: 1, z: CZ, r: REACH, priority: 4,
          label: `Start Middle Wash - ${GOAL} centred washes`,
          act: () => this.start(),
        });
      }
    }
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible, done: this.done,
      angle: Math.round(this.angle * 10) / 10, centred: this.centred(),
      timeLeft: this.live ? Math.max(0, Math.ceil(this.endAt - this.game.time)) : 0,
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.board.visible = false;
    this.hud?.remove();
    this.ring.remove();
    this.streaks.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.lampMat.dispose();
    delete (this.game as any).windowWashHang;
  }
}
