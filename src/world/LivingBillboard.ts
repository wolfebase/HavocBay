import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = -41, CZ = -41;
const HIJACK_S = 90;
const POST_S = 1;
const NEED = 4;
const FAR = 300;
const SAVE_KEY = 'havocbay-living-billboard';

interface Msg { head: string; sub: string; c0: string; c1: string; fg: string; accent: string }
const MSGS: Msg[] = [
  { head: 'YOUR TAXES BUILT THIS AD', sub: 'THANKS, HAVOC BAY', c0: '#1aa89a', c1: '#0a4a5a', fg: '#ffffff', accent: '#f2c230' },
  { head: 'FREE PIZZA IF YOU READ THIS', sub: 'NO PIZZA. JUST VIBES.', c0: '#c8262c', c1: '#3a0a0a', fg: '#ffffff', accent: '#ffd34d' },
  { head: 'COPS ARE TOO SLOW', sub: 'MEET ME AT THE PIER', c0: '#3a0a5a', c1: '#0a0a1a', fg: '#ff5a5a', accent: '#36d8ff' },
  { head: 'THE BANK GUARDS ARE NAPPING', sub: 'ASK THE TELLER NICELY', c0: '#141414', c1: '#5a3a0a', fg: '#ffe98a', accent: '#ff2266' },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

const _up = new THREE.Vector3(0, 1, 0);
const _xAxis = new THREE.Vector3(1, 0, 0);
const _qY = new THREE.Quaternion();
const _qP = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _c = new THREE.Color();

export class LivingBillboard implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private folk: Crowd;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private texture: THREE.CanvasTexture;
  private faceMat: THREE.MeshBasicMaterial;
  private glowMat: THREE.MeshStandardMaterial;
  private frameGeo: THREE.BufferGeometry | null = null;
  private screenGeo: THREE.PlaneGeometry;
  private lampMesh: THREE.Mesh | null = null;
  private wave: ReturnType<typeof inst.batch> | null = null;
  private car: any = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private active = false;
  private timeLeft = 0;
  private pick = 0;
  private postedCount = 0;
  private posted = -1;
  private gaze = 0;
  private upFlags = new Array<boolean>(8).fill(false);
  private waveSet = new Array<boolean>(8).fill(false);
  private flashT = 0;

  constructor(private game: Game) {
    (game as any).livingBillboard = this;
    this.canvas = document.createElement('canvas');
    this.canvas.width = 960; this.canvas.height = 360;
    this.ctx = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;
    this.faceMat = mats.uniqueBasic({ map: this.texture, toneMapped: false });
    this.glowMat = mats.unique({ color: 0x1a0a14, emissive: 0xff2a9a, emissiveIntensity: 1.2, roughness: 0.4 });
    this.screenGeo = new THREE.PlaneGeometry(11.2, 3.8);

    this.group.name = 'living-billboard';
    this.buildFrame();
    const screen = new THREE.Mesh(this.screenGeo, this.faceMat);
    screen.position.set(CX - 1.25, 5.2, CZ);
    screen.rotation.y = Math.PI / 2;
    screen.frustumCulled = false;
    this.group.add(screen);
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.22, 1.6), this.glowMat);
    lamp.position.set(CX - 1.05, 7.55, CZ);
    this.lampMesh = lamp;
    this.group.add(lamp);

    props.add(this.group, 'neon', { x: CX - 1.0, y: 8.4, z: CZ, rotY: Math.PI / 2, text: 'LIVE', color: 0xff2a9a });
    props.add(this.group, 'floodlight', { x: CX + 1.5, z: CZ - 7.5, rotY: Math.PI });
    props.add(this.group, 'lamp', { x: CX + 6, z: CZ - 7.5 });
    props.add(this.group, 'stall', { x: CX - 6.5, z: CZ - 6.5, rotY: Math.PI / 4, text: 'NEON SNACKS', color: 0xff2a9a });
    props.add(this.group, 'barrier', { x: CX + 6.5, z: CZ + 7.5, rotY: -0.3 });
    props.add(this.group, 'cones', { x: CX + 8.5, z: CZ - 6.5, rotY: Math.PI / 2 });

    game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX + 6, y: 0.05, z: CZ, scale: 2.5, color: 0xff2a9a, owner: this.group });
    this.wave = inst.batch('orb', 8, { owner: this.group, base: new THREE.Matrix4().makeScale(0.28, 0.28, 0.28) });
    this.folk = crowd('casual', 8, { owner: this.group });
    this.spawnCar();

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);

    this.load();
    this.drawFace(this.posted >= 0 ? this.posted : -1);
  }

  private buildFrame() {
    const parts: THREE.BufferGeometry[] = [];
    for (const side of [-1, 1]) {
      parts.push(tint(new THREE.BoxGeometry(0.28, 8.2, 0.28).translate(CX - 2, 4.1, CZ + side * 5.6), 0x39434e));
      parts.push(tint(new THREE.BoxGeometry(0.2, 8.2, 0.2).translate(CX - 1.2, 4.1, CZ + side * 5.6), 0x2b3a4a));
      for (let k = 0; k < 4; k++) parts.push(tint(new THREE.BoxGeometry(1.2, 0.12, 0.12).translate(CX - 1.6, 1 + k * 2, CZ + side * 5.6), 0xd8a832));
    }
    parts.push(tint(new THREE.BoxGeometry(1.1, 0.3, 12).translate(CX - 1.6, 8.1, CZ), 0x39434e));
    parts.push(tint(new THREE.BoxGeometry(0.18, 0.18, 12).translate(CX - 1.6, 7.35, CZ), 0xff2a9a));
    parts.push(tint(new THREE.BoxGeometry(0.24, 4.6, 12.4).translate(CX - 1.55, 5.2, CZ), 0x14181e));
    parts.push(tint(new THREE.BoxGeometry(1.3, 1.4, 3).translate(CX - 1.6, 0.7, CZ), 0x14181e));
    const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.frameGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private spawnCar() {
    try {
      const v = this.game.spawnVehicle('sedan', _pos.set(CX + 13, 0.9, CZ - 6.5), Math.PI / 2, 0x2a6fd8);
      if (v) { v.input.handbrake = true; this.car = v; }
    } catch { /* no vehicles on this build */ }
  }

  private startHijack() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'billboard hijack')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.active = true; this.timeLeft = HIJACK_S; this.pick = 0; this.postedCount = 0;
    this.game.hud.toast('GAZE HIJACK', 'post only while the crowd looks up');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX + 6, 1, CZ) });
    this.game.bus.emit('mission', { kind: 'start', id: 'living-billboard', text: 'Post on the gaze' });
  }

  private attemptPost() {
    if (!this.active) return;
    if (this.gaze >= 0.5) {
      this.posted = this.pick;
      this.postedCount++;
      this.drawFace(this.pick);
      this.flashT = 0.6;
      this.game.bus.emit('mission', { kind: 'objective', id: 'living-billboard', text: `${this.postedCount} of ${NEED} posted` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX + 6, 1, CZ) });
      if (this.postedCount >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'gaze post' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'living-billboard' });
        this.game.hud.toast('STREET READ IT', `${NEED} posted - ${PAY.job} dollars`);
        this.active = false; this.save();
      } else {
        this.pick = (this.pick + 1) % MSGS.length;
        this.game.hud.toast('POSTED', `${MSGS[this.posted].head} - ${this.postedCount}/${NEED}`);
      }
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.flashT = 0.6;
      try { this.game.wanted.addHeat(25); } catch { /* wanted not ready */ }
      this.game.hud.toast('LOOKED AWAY', '10 seconds lost - heat rising');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX + 6, 1, CZ) });
      if (this.timeLeft <= 0) this.endHijack(false);
    }
  }

  private endHijack(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'living-billboard' });
      this.game.hud.toast('HIJACK OVER', 'the crew pulled the plug');
    }
  }

  private drawFace(i: number) {
    const ctx = this.ctx; if (!ctx) return;
    const W = this.canvas.width, H = this.canvas.height;
    const m = i >= 0 ? MSGS[i] : null;
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, m ? m.c0 : '#3a0a2a'); grad.addColorStop(1, m ? m.c1 : '#12060e');
    ctx.fillStyle = grad; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = m ? m.accent : '#ff2a9a'; ctx.fillRect(0, 0, W, 8); ctx.fillRect(0, H - 8, W, 8);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = m ? m.accent : '#ff2a9a';
    ctx.font = '900 30px "Arial Black", Impact, Arial, sans-serif';
    ctx.fillText(m ? '*** POSTED ON THE GAZE ***' : '*** NEON STRIP - LIVE ***', W / 2, 48);
    const head = m ? m.head : 'WATCH THE CROWD';
    const sub = m ? m.sub : 'HEADS UP = YOUR AD GOES LIVE';
    let px = 76;
    const fit = () => { ctx.font = `900 ${px}px "Arial Black", Impact, Arial, sans-serif`; };
    fit();
    const words = head.split(' ');
    const lines: string[] = []; let cur = '';
    for (const w of words) {
      const t = cur ? cur + ' ' + w : w;
      fit(); if (ctx.measureText(t).width > W - 80 && cur) { lines.push(cur); cur = w; } else cur = t;
    }
    if (cur) lines.push(cur);
    while (lines.length > 2 && px > 34) { px -= 6; fit(); }
    ctx.fillStyle = m ? m.fg : '#ffffff';
    lines.forEach((l, k) => ctx.fillText(l, W / 2, 150 + k * (px + 10)));
    ctx.fillStyle = m ? m.accent : '#ffd98a'; ctx.font = 'bold 34px Arial, sans-serif';
    ctx.fillText(sub, W / 2, H - 58);
    ctx.fillStyle = m ? m.fg : '#ffffff'; ctx.font = 'bold 20px Arial, sans-serif';
    ctx.fillText('POSTED BY YOU - HAVOC BAY', W / 2, H - 24);
    this.texture.needsUpdate = true;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}');
      const p = Number(s.posted);
      if (Number.isInteger(p) && p >= 0 && p < MSGS.length) this.posted = p;
    } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ posted: this.posted })); } catch { /* private mode */ }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const dc = Math.hypot(cam.x - CX, cam.z - CZ);
    this.group.visible = dc <= FAR;
    if (dc > FAR) { this.setHud(''); return; }
    const p = this.game.player.position;
    const nearFoot = Math.hypot(p.x - (CX + 6), p.z - CZ) < 8;

    // Gaze wave: heads tip up in a travelling wave; the lamp and orbs follow.
    let upCount = 0;
    for (let i = 0; i < 8; i++) {
      const up = Math.sin(this.game.time * 1.3 - i * 0.9) > 0.05;
      if (up) upCount++;
      const x = CX + 5.5 + (i % 2) * 1.3, z = CZ - 6 + i * 1.7;
      this.folk.setAt(i, x, 0, z, Math.atan2(CX - x, CZ - z));
      if (up !== this.upFlags[i]) {
        this.upFlags[i] = up;
        _qY.setFromAxisAngle(_up, Math.atan2(CX - x, CZ - z));
        _qP.setFromAxisAngle(_xAxis, up ? -0.35 : 0);
        this.folk.tilt(i, up ? _qY.multiply(_qP) : null);
        if (this.wave) {
          _m.makeTranslation(x, 2.35, z);
          this.wave.setMatrixAt(i, _m);
          this.wave.setColorAt(i, _c.setHex(up ? 0xff2a9a : 0x555a66));
          this.waveSet[i] = true;
        }
      }
    }
    this.gaze = upCount / 8;
    const gazing = this.gaze >= 0.5;
    if (this.flashT > 0) this.flashT -= dt;
    const pulse = this.flashT > 0 ? 2.6 : gazing ? 1.6 + Math.sin(this.game.time * 6) * 0.4 : 0.35;
    if (Math.abs(this.glowMat.emissiveIntensity - pulse) > 0.05) this.glowMat.emissiveIntensity = pulse;

    if (!this.active && !this.game.player.vehicle && !this.game.dead && nearFoot) {
      this.ring.setVisible(true);
      (this.game as any).interact?.offer({
        id: 'living-billboard', x: CX + 6, y: 1, z: CZ, r: 4.5, priority: 4,
        label: `Hijack the ad - ${PAY.petty} dollars`,
        act: () => this.startHijack(),
      });
      this.setHud('');
    } else if (this.active) {
      this.ring.setVisible(true);
      if (Math.hypot(p.x - (CX + 6), p.z - CZ) > 15) { this.endHijack(false); this.setHud(''); return; }
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.endHijack(false); this.setHud(''); return; }
      if (this.game.input.pressed('KeyA')) this.pick = (this.pick + 3) % MSGS.length;
      else if (this.game.input.pressed('KeyD')) this.pick = (this.pick + 1) % MSGS.length;
      (this.game as any).interact?.offer({
        id: 'living-billboard-post', x: CX + 6, y: 1, z: CZ, r: 6, priority: 5, hold: POST_S,
        label: gazing ? `Hold to post: ${MSGS[this.pick].head}` : `Wait - crowd looking away: ${MSGS[this.pick].head}`,
        act: () => this.attemptPost(),
      });
      this.setHud(gazing
        ? `GAZING UP - hold to post ${this.postedCount}/${NEED} - ${Math.ceil(this.timeLeft)}s`
        : `CROWD LOOKING AWAY - wait for the wave - ${Math.ceil(this.timeLeft)}s`);
    } else this.ring.setVisible(false);
    if (this.active) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff2a9a', size: 9 });
  }

  debug() {
    return { active: this.active, visible: this.group.visible, gaze: this.gaze, posted: this.postedCount, pick: MSGS[this.pick].head, timeLeft: Math.max(0, Math.round(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.folk?.dispose();
    try { this.ring.remove(); } catch { /* already gone */ }
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.frameGeo?.dispose();
    this.screenGeo.dispose();
    this.lampMesh?.geometry.dispose();
    this.texture.dispose();
    this.faceMat.dispose();
    this.glowMat.dispose();
    delete (this.game as any).livingBillboard;
  }
}
