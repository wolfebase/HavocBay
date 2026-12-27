import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const CX = -12, CZ = -95;
const NEAR = 300;
const OPEN_H = 8, CLOSE_H = 22;
const RADIUS = 2.6; // wheel stays on the pavement west of street x = 0
const SPIN_TIME = 0.7;

const SCENES = [
  { name: 'BAY', mood: 'SEA AIR', sky: 0x7ec8e8, ground: 0xe8d8a0 },
  { name: 'NEON', mood: 'NEON RUSH', sky: 0x1a1030, ground: 0x2a1a4a },
  { name: 'DESERT', mood: 'HOT DRY', sky: 0xf2b95e, ground: 0xd99a4e },
  { name: 'GARDEN', mood: 'GREEN CALM', sky: 0x9ad98a, ground: 0x4a8a3a },
  { name: 'ROOFTOPS', mood: 'CITY HIGH', sky: 0x4a5a8a, ground: 0x5a5a66 },
] as const;

const _col = new THREE.Color();
const _v = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, arr = new Float32Array(n * 3);
  _col.set(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _col.r; arr[i * 3 + 1] = _col.g; arr[i * 3 + 2] = _col.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
}
function part(g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  tint(g, hex); g.translate(x, y, z); return g;
}
function box(w: number, h: number, d: number): THREE.BufferGeometry { return new THREE.BoxGeometry(w, h, d).toNonIndexed(); }
function sph(r: number, w = 10, h = 8): THREE.BufferGeometry { return new THREE.SphereGeometry(r, w, h).toNonIndexed(); }

export class MugshotModel implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private wheel = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff4fd8', size: 10 };
  private geos: THREE.BufferGeometry[] = [];
  private state: 'idle' | 'spinning' | 'ready' = 'idle';
  private front = 0;
  private mood = 0;
  private streak = 0;
  private wins = 0;
  private yaw = 0;
  private spinFrom = 0;
  private spinTo = 0;
  private spinT = 0;
  private signTex: THREE.CanvasTexture | null = null;
  private signCanvas: HTMLCanvasElement | null = null;
  private signCtx: CanvasRenderingContext2D | null = null;
  private lastSign = '';
  private disposed = false;

  constructor(private game: Game) {
    (game as any).mugshotModel = this;
    this.group.name = 'mugshot-model';
    this.load();
    this.liveGroup.name = 'mugshot-model-live';
    this.liveGroup.visible = false;
    this.buildSet();
    this.buildWheel();
    this.buildMoodSign();
    props.add(this.liveGroup, 'lamp', { x: CX - 2, z: CZ - 2.6, color: 0xffd27a });
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    // At rest: only this MUGSHOT sign + one ring at (CX, CZ). Set, wheel and
    // mood board live in liveGroup, shown only while spinning / ready.
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'MUGSHOT', color: 0xffd23f });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.6, color: 0xffd23f, owner: this.group });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'mugshot', name: 'MUGSHOT', glyph: 'M', bg: '#8a2a6a',
        rows: () => [
          { t: 'Mugshot Wheel', s: `${this.streak}/5 streak - match the mood sign`, c: '#ff9ad8' },
          { t: 'Turn the wheel', s: this.hoursOpen() ? `${OPEN_H}:00-${CLOSE_H}:00, match pays ${PAY.petty} dollars` : 'Set closed', act: () => this.turn() },
        ],
      });
    } catch { /* phone optional */ }
    this.drawSign();
  }

  busy(): boolean { return this.state !== 'idle'; }

  debug() {
    return { active: this.state !== 'idle', visible: this.group.visible, state: this.state, front: SCENES[this.front].name, mood: SCENES[this.mood].mood, streak: this.streak, hoursOpen: this.hoursOpen(), wins: this.wins };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private load() { try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-mugshot') ?? '{}').wins) || 0; } catch { this.wins = 0; } }
  private save() { try { localStorage.setItem('havocbay-mugshot', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }

  private buildSet() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(box(4.6, 0.14, 5.2), 0x8a8a86, CX, 0.07, CZ));
    parts.push(part(box(0.3, 3.6, 0.3), 0x9a7434, CX - 2, 1.8, CZ - 2.2));
    parts.push(part(box(0.3, 3.6, 0.3), 0x9a7434, CX + 2, 1.8, CZ - 2.2));
    parts.push(part(box(0.3, 3.6, 0.3), 0x9a7434, CX - 2, 1.8, CZ + 2.2));
    parts.push(part(box(0.3, 3.6, 0.3), 0x9a7434, CX + 2, 1.8, CZ + 2.2));
    parts.push(part(box(4.4, 0.22, 0.3), 0x9a7434, CX, 3.6, CZ - 2.2));
    parts.push(part(box(4.4, 0.22, 0.3), 0x9a7434, CX, 3.6, CZ + 2.2));
    parts.push(part(box(0.9, 1.1, 0.6), 0x4a4a50, CX + 2.2, 0.55, CZ + 1.2, 0, -0.3));
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.liveGroup.add(m);
    }
  }

  private buildWheel() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => parts.push(part(g, hex, x, y, z, rx, ry, rz));
    for (let i = 0; i < SCENES.length; i++) {
      const a = (i / SCENES.length) * Math.PI * 2;
      const px = Math.sin(a) * RADIUS, pz = Math.cos(a) * RADIUS;
      // Panel board faces outward (local +z after ry = a), built in a sub-frame then rotated.
      const sub: THREE.BufferGeometry[] = [];
      const s = SCENES[i];
      const push = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => sub.push(part(g, hex, x, y, z, rx, ry, rz));
      push(box(3.4, 3, 0.12), s.sky, 0, 1.5, 0);
      push(box(3.4, 0.7, 0.14), s.ground, 0, 0.35, 0.02);
      push(box(3.6, 0.18, 0.2), 0x2a2a30, 0, 3.05, 0.02);
      push(box(3.6, 0.18, 0.2), 0x2a2a30, 0, -0.05, 0.02);
      push(box(0.18, 3.2, 0.2), 0x2a2a30, -1.7, 1.5, 0.02);
      push(box(0.18, 3.2, 0.2), 0x2a2a30, 1.7, 1.5, 0.02);
      if (i === 0) { // BAY: sun, sea waves, sailboat
        push(sph(0.38, 10, 8), 0xffd23f, -1.1, 2.5, 0.08);
        push(box(3.3, 0.14, 0.06), 0x2f9ec8, 0, 0.55, 0.09);
        push(box(3.3, 0.14, 0.06), 0x2f9ec8, 0, 0.85, 0.09);
        push(box(0.08, 0.7, 0.08), 0x6a4a2a, -0.5, 0.9, 0.1);
        push(box(0.5, 0.45, 0.04), 0xffffff, -0.22, 1.05, 0.1);
      } else if (i === 1) { // NEON: glowing bars and stars
        push(box(0.25, 2.4, 0.06), 0xff4fd8, -1.1, 1.5, 0.09);
        push(box(0.25, 2.4, 0.06), 0x35e0ff, 1.1, 1.5, 0.09);
        push(box(2.2, 0.22, 0.06), 0xffd23f, 0, 2.5, 0.09);
        for (const [fx, fy] of [[-0.5, 1.9], [0.4, 2.2], [-1.45, 1.1], [1.45, 0.9]] as const) push(sph(0.07, 6, 5), 0xffffff, fx, fy, 0.09);
      } else if (i === 2) { // DESERT: sun, dunes, cactus
        push(sph(0.42, 10, 8), 0xffe08a, 1.1, 2.5, 0.08);
        push(box(3.3, 0.5, 0.06), 0xc07a3a, 0, 0.2, 0.09, 0, 0, -0.08);
        push(box(3.3, 0.4, 0.06), 0xe0a85a, 0, 0.6, 0.09, 0, 0, 0.1);
        push(new THREE.CylinderGeometry(0.12, 0.12, 1.1, 8).toNonIndexed(), 0x3a8a4a, -1.1, 1.1, 0.09);
        push(new THREE.CylinderGeometry(0.08, 0.08, 0.4, 8).toNonIndexed(), 0x3a8a4a, -1.28, 1.25, 0.09, 0, 0, 1.1);
      } else if (i === 3) { // GARDEN: tree, flowers, hedge
        push(new THREE.CylinderGeometry(0.09, 0.12, 0.9, 8).toNonIndexed(), 0x6a4a2a, -1.1, 0.95, 0.09);
        push(sph(0.55, 10, 8), 0x3a9a4a, -1.1, 1.7, 0.09);
        push(box(3.3, 0.5, 0.06), 0x2f6a2f, 0, 0.25, 0.09);
        for (const [fx, fy] of [[-0.4, 0.75], [0.5, 0.8], [1.2, 0.7], [0.1, 0.65]] as const) push(sph(0.12, 8, 6), 0xff7ab8, fx, fy, 0.1);
      } else { // ROOFTOPS: towers, lit windows, antenna
        push(box(0.9, 1.9, 0.1), 0x33333e, -1.2, 1.15, 0.08);
        push(box(0.8, 2.5, 0.1), 0x42424e, 0.1, 1.45, 0.08);
        push(box(0.9, 1.4, 0.1), 0x2c2c36, 1.25, 1.0, 0.08);
        for (const [wx, wy] of [[-1.35, 1.7], [-1.05, 1.3], [0.0, 2.1], [0.2, 1.6], [1.1, 1.3]] as const) push(box(0.14, 0.18, 0.05), 0xffd23f, wx, wy, 0.14);
        push(box(0.06, 0.7, 0.06), 0x111111, 0.1, 3.1, 0.08);
      }
      for (const g of sub) { g.rotateY(a); g.translate(px, 0, pz); parts.push(g); }
    }
    // Spokes and hub, fixed to the wheel frame.
    for (let i = 0; i < SCENES.length; i++) {
      const a = (i / SCENES.length) * Math.PI * 2;
      add(box(0.22, 0.22, RADIUS), 0x8a6a3a, Math.sin(a) * (RADIUS / 2), 1.5, Math.cos(a) * (RADIUS / 2), 0, a, 0);
    }
    add(new THREE.CylinderGeometry(0.35, 0.35, 3.4, 12).toNonIndexed(), 0x6a4a2a, 0, 1.5, 0);
    add(new THREE.CylinderGeometry(0.14, 0.14, 3.8, 10).toNonIndexed(), 0x9a7434, 0, 1.7, 0);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.wheel.add(m);
    }
    this.wheel.name = 'mugshot-wheel';
    this.wheel.position.set(CX, 0, CZ);
    this.liveGroup.add(this.wheel);
  }

  private buildMoodSign() {
    this.signCanvas = document.createElement('canvas');
    this.signCanvas.width = 256; this.signCanvas.height = 128;
    this.signCtx = this.signCanvas.getContext('2d');
    this.signTex = new THREE.CanvasTexture(this.signCanvas);
    const mat = new THREE.MeshBasicMaterial({ map: this.signTex });
    this.geos.push(new THREE.PlaneGeometry(2.4, 1.2).toNonIndexed());
    const mesh = new THREE.Mesh(this.geos[this.geos.length - 1], mat);
    mesh.position.set(CX + 2.4, 1.5, CZ + 2.6);
    this.liveGroup.add(mesh);
    const postGeo = box(0.18, 1.1, 0.18).toNonIndexed(); postGeo.translate(CX + 2.4, 0.55, CZ + 2.6);
    const postGeo2 = mergeGeometries([postGeo], false);
    if (postGeo2) { this.geos.push(postGeo2); const pm = new THREE.Mesh(postGeo2, mats.std({ color: 0x9a7434, roughness: 0.8 })); pm.castShadow = false; this.liveGroup.add(pm); }
    (this as any)._signMat = mat;
  }

  private drawSign() {
    const key = `${SCENES[this.mood].mood}|${SCENES[this.front].name}|${this.streak}`;
    if (key === this.lastSign || !this.signCtx || !this.signCanvas || !this.signTex) return;
    this.lastSign = key;
    const c = this.signCtx;
    c.fillStyle = '#1a1426'; c.fillRect(0, 0, 256, 128);
    c.fillStyle = '#ff4fd8'; c.fillRect(0, 0, 256, 10); c.fillRect(0, 118, 256, 10);
    c.fillStyle = '#ffd98a'; c.font = 'bold 22px sans-serif'; c.textAlign = 'center';
    c.fillText('PED MOOD', 128, 42);
    c.fillStyle = '#ffffff'; c.font = 'bold 34px sans-serif';
    c.fillText(SCENES[this.mood].mood, 128, 84);
    c.fillStyle = '#9ad98a'; c.font = 'bold 18px sans-serif';
    c.fillText(`STREAK ${this.streak}/5`, 128, 108);
    this.signTex.needsUpdate = true;
  }

  private rollMood() {
    let next = this.mood;
    while (next === this.mood) next = Math.floor(Math.random() * SCENES.length);
    this.mood = next;
    this.drawSign();
  }

  private turn() {
    if (this.state !== 'idle' || this.disposed || this.game.player.vehicle || this.game.dead) return;
    if (!this.hoursOpen()) { this.game.hud.toast('MUGSHOT SET CLOSED', `Posing runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    let next = this.front;
    while (next === this.front) next = Math.floor(Math.random() * SCENES.length);
    this.front = next;
    this.spinFrom = this.yaw;
    this.spinTo = -((next / SCENES.length) * Math.PI * 2);
    // Keep spinning forward (negative yaw direction) to the nearest equivalent angle.
    while (this.spinTo > this.spinFrom) this.spinTo -= Math.PI * 2;
    this.spinT = 0;
    this.liveGroup.visible = true;
    this.state = 'spinning';
    this.rollMood();
    this.game.bus.emit('mission', { kind: 'objective', id: 'mugshot-model', text: `Wheel on ${SCENES[next].name} - mood is ${SCENES[this.mood].mood}` });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.5 }); } catch {}
  }

  private shoot() {
    if (this.state !== 'ready' || this.disposed) return;
    const match = this.front === this.mood;
    if (match) {
      this.streak++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: `mugshot ${SCENES[this.front].name.toLowerCase()} match` });
      this.game.hud.toast('MATCH!', `${SCENES[this.front].name} fits ${SCENES[this.mood].mood} - +${PAY.petty} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch {}
      if (this.streak >= 5) {
        this.streak = 0; this.wins++; this.save();
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'mugshot 5-streak' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'mugshot-model' });
        this.game.hud.toast('FIVE IN A ROW!', `+${PAY.job} dollars bonus`);
      }
      this.state = 'idle'; this.liveGroup.visible = false;
      this.rollMood();
    } else {
      this.streak = 0;
      this.game.hud.toast('WRONG BACKDROP', `${SCENES[this.front].name} does not fit ${SCENES[this.mood].mood} - streak reset`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 }); } catch {}
      this.state = 'idle'; this.liveGroup.visible = false;
      this.rollMood();
    }
    this.drawSign();
  }

  update(dt: number) {
    if (this.disposed) return;
    const p = this.game.player?.position;
    if (!p || this.game.dead) { if (this.state !== 'idle') { this.state = 'idle'; this.liveGroup.visible = false; } this.setHud(''); return; }
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR && this.state === 'idle') { this.group.visible = false; this.liveGroup.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.liveGroup.visible = this.state !== 'idle';
    const near = Math.hypot(p.x - CX, p.z - CZ) < 7 && !this.game.player.vehicle;

    if (this.state === 'spinning') {
      this.spinT += dt;
      const t = Math.min(1, this.spinT / SPIN_TIME);
      const ease = 1 - Math.pow(1 - t, 3);
      this.yaw = this.spinFrom + (this.spinTo - this.spinFrom) * ease;
      this.wheel.rotation.y = this.yaw;
      this.setHud(`WHEEL TURNING... ${Math.ceil(this.timeLeftOf())}s`);
      if (t >= 1) { this.state = 'ready'; this.yaw = this.spinTo; this.wheel.rotation.y = this.yaw; this.drawSign(); }
      return;
    }
    if (this.state === 'ready') {
      this.setHud(`FRONT: ${SCENES[this.front].name} - MOOD: ${SCENES[this.mood].mood} - streak ${this.streak}/5`);
      if (near) (this.game as any).interact?.offer({
        id: 'mugshot-shoot', x: CX, y: 1, z: CZ + 3.2, r: 4, priority: 8, hold: 1,
        label: `Hold to shoot ${SCENES[this.front].name} - ${PAY.petty} dollars if it matches`, act: () => this.shoot(),
      });
      this.game.frameBlips.push(this.blip);
      return;
    }
    // idle
    if (near && this.hoursOpen()) {
      this.setHud(`MUGSHOT WHEEL - turn for ${SCENES[this.mood].mood}, match pays ${PAY.petty} dollars`);
      (this.game as any).interact?.offer({
        id: 'mugshot-turn', x: CX, y: 1, z: CZ + 3.2, r: 4, priority: 4,
        label: `Turn the backdrop wheel - mood ${SCENES[this.mood].mood}`, act: () => this.turn(),
      });
    } else if (near) {
      this.setHud(`MUGSHOT WHEEL ${OPEN_H}:00-${CLOSE_H}:00 - match the mood sign`);
    } else this.setHud('');
  }

  private timeLeftOf() { return Math.max(0, SPIN_TIME - this.spinT); }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.signTex?.dispose();
    const m = (this as any)._signMat as THREE.Material | undefined;
    m?.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).mugshotModel;
  }
}
