import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from './Bank';

const CX = -258.5, CZ = 123;
const CART_Z = 127;
const INTERVAL = 300, DURATION = 90, N = 6;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _cold = new THREE.Color(0x9fdcff);
const _hot = new THREE.Color(0xff9a4d);

interface Bar { heat: number; left: number; sold: boolean; melted: boolean; x: number; z: number; }

function coloured(geo: THREE.BufferGeometry, hex: number) {
  const c = new THREE.Color(hex), n = geo.attributes.position.count, arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class IceCartMelt implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private cartGroup = new THREE.Group();
  private bars: InstBatch;
  private folk: Crowd;
  private barList: Bar[] = [];
  private ring: ReturnType<typeof inst.add>;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private meltT = 0;
  private nextMelt = 0;
  private meltAcc = 0;
  private sold = 0;
  private hottestIdx = -1;
  private blip = { x: CX, z: CART_Z, color: '#7fd8ff', size: 9 };

  constructor(private game: Game) {
    (game as any).iceCartMelt = this;
    this.group.name = 'ice-cart-melt';
    this.cartGroup.name = 'ice-cart-live';
    this.cartGroup.visible = false;
    this.group.add(this.cartGroup);
    game.gfx.scene.add(this.group);
    this.nextMelt = game.time + 12;

    // At rest: only this ICE sign (3 m from the ring, leaving the pavement free).
    props.add(this.group, 'sign', { x: CX, z: CZ - 3, rotY: Math.PI / 2, text: 'ICE', color: 0x7fd8ff });

    this.buildCart();
    // The one rest ring (<= 3 m) at -258.5, 123; it stays on the main group so it shows at rest.
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.4, color: 0x7fd8ff, owner: this.group });
    this.bars = inst.batch('ice-bar', N, { owner: this.cartGroup });
    this.bars.visible = false;
    const heats = [1.6, 0.55, 1.25, 0.8, 1.45, 0.65];
    for (let i = 0; i < N; i++) {
      const row = i % 3, col = Math.floor(i / 3);
      this.barList.push({ heat: heats[i], left: 1, sold: false, melted: false, x: CX - 0.45 + col * 0.9, z: CART_Z - 0.7 + row * 0.7 });
    }
    this.folk = crowd('worker', 1, { owner: this.group, look: () => ({ top: 0x3fa8d8 }) });
    this.folk.setAt(0, -257.1, 0, 126.1, Math.PI / 2);
    this.folk.setVisible(0, false);

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bdeaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildCart() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const g = coloured(geo, hex).toNonIndexed();
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
      g.translate(x, y, z); parts.push(g);
    };
    add(new THREE.BoxGeometry(1.45, 0.22, 2.5), 0x5a3a22, CX, 0.55, CART_Z);
    add(new THREE.BoxGeometry(1.3, 0.65, 2.3), 0x2a6f9f, CX, 0.95, CART_Z);
    add(new THREE.BoxGeometry(1.42, 0.12, 2.42), 0xd9b36a, CX, 1.33, CART_Z);
    add(new THREE.BoxGeometry(1.12, 0.14, 2.05), 0xdff4ff, CX, 1.42, CART_Z);
    add(new THREE.BoxGeometry(1.42, 0.12, 0.18), 0x8a5a2b, CX, 1.28, CART_Z - 1.18);
    add(new THREE.BoxGeometry(1.42, 0.12, 0.18), 0x8a5a2b, CX, 1.28, CART_Z + 1.18);
    add(new THREE.BoxGeometry(0.14, 0.55, 0.14), 0x4a3220, CX - 0.55, 0.28, CART_Z - 1.0);
    add(new THREE.BoxGeometry(0.14, 0.55, 0.14), 0x4a3220, CX + 0.55, 0.28, CART_Z - 1.0);
    add(new THREE.BoxGeometry(0.14, 0.55, 0.14), 0x4a3220, CX - 0.55, 0.28, CART_Z + 1.0);
    add(new THREE.BoxGeometry(0.14, 0.55, 0.14), 0x4a3220, CX + 0.55, 0.28, CART_Z + 1.0);
    add(new THREE.CylinderGeometry(0.28, 0.28, 0.14, 12), 0x222222, CX - 0.72, 0.28, CART_Z - 0.85, 0, 0, Math.PI / 2);
    add(new THREE.CylinderGeometry(0.28, 0.28, 0.14, 12), 0x222222, CX + 0.72, 0.28, CART_Z - 0.85, 0, 0, Math.PI / 2);
    add(new THREE.CylinderGeometry(0.28, 0.28, 0.14, 12), 0x222222, CX - 0.72, 0.28, CART_Z + 0.85, 0, 0, Math.PI / 2);
    add(new THREE.CylinderGeometry(0.28, 0.28, 0.14, 12), 0x222222, CX + 0.72, 0.28, CART_Z + 0.85, 0, 0, Math.PI / 2);
    add(new THREE.CylinderGeometry(0.05, 0.05, 0.8, 8), 0x8a5a2b, CX - 0.55, 1.1, CART_Z + 1.45, Math.PI / 2.4);
    add(new THREE.CylinderGeometry(0.05, 0.05, 0.8, 8), 0x8a5a2b, CX + 0.55, 1.1, CART_Z + 1.45, Math.PI / 2.4);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.cartGroup.add(mesh);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.live; }

  start() { if (!this.live && !this.disposed) this.startMelt(); }

  stop() { if (this.live) this.endMelt(false); }

  private startMelt() {
    this.live = true; this.meltT = 0; this.meltAcc = 0; this.sold = 0;
    const heats = [1.6, 0.55, 1.25, 0.8, 1.45, 0.65];
    for (let i = heats.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [heats[i], heats[j]] = [heats[j], heats[i]]; }
    let best = -1;
    this.barList.forEach((b, i) => { b.heat = heats[i]; b.left = 1; b.sold = false; b.melted = false; if (best < 0 || b.heat > this.barList[best].heat) best = i; });
    this.hottestIdx = best;
    this.cartGroup.visible = true;
    this.bars.visible = true;
    this.folk.setAt(0, -257.1, 0, 126.1, Math.PI / 2);
    this.folk.act(0, 'work');
    this.refreshBars();
    this.game.hud.toast('ICE MELTING', 'Sell the hottest bar first - it pays double');
    this.snd('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', 0.6);
    this.game.bus.emit('mission', { kind: 'start', id: 'ice-cart-melt', text: 'Sell all 6 ice bars before they melt' });
  }

  private endMelt(ok: boolean) {
    const was = this.live;
    this.live = false;
    this.nextMelt = this.game.time + INTERVAL;
    this.cartGroup.visible = false;
    this.bars.visible = false;
    this.folk.setVisible(0, false);
    this.folk.act(0, 'stand');
    this.setHud('');
    if (!was) return;
    if (ok || this.sold >= N) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'ice-cart-melt' });
      this.game.hud.toast('MELT BANKED', `All 6 bars sold - ${this.sold} of ${N}`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ice-cart-melt' });
      this.game.hud.toast('ICE MELTED AWAY', `${this.sold} of ${N} sold before the sun took the rest`);
    }
  }

  private sunFactor() {
    const h = this.game.gfx.timeOfDay;
    if (h >= 12 && h < 15) return 1.2;
    if (h >= 8 && h < 18) return 1;
    return 0.4;
  }

  private hottestRemaining(): Bar | null {
    let best: Bar | null = null;
    for (const b of this.barList) {
      if (b.sold || b.melted) continue;
      if (!best || b.heat > best.heat || (b.heat === best.heat && b.left < best.left)) best = b;
    }
    return best;
  }

  private sellHottest() {
    if (!this.live) return;
    const b = this.hottestRemaining();
    if (!b) return;
    b.sold = true; this.sold++;
    const pay = b.heat >= 1.4 ? Math.round(PAY.job / 6) * 2 : Math.round(PAY.job / 6);
    this.game.bus.emit('cash', { amount: pay, reason: 'ice bar sold' });
    this.game.hud.toast(b.heat >= 1.4 ? 'HOTTEST BAR SOLD' : 'BAR SOLD', `+${pay} dollars - ${this.sold} of ${N}`);
    this.snd('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.55);
    this.refreshBars();
    if (this.sold >= N) this.endMelt(true);
  }

  private refreshBars() {
    for (let i = 0; i < N; i++) {
      const b = this.barList[i];
      if (b.sold || b.melted) { _p.set(b.x, -5, b.z); _q.identity(); _s.set(0.001, 0.001, 0.001); }
      else {
        const k = 0.35 + b.left * 0.65;
        _p.set(b.x, 1.55 + 0.14 * k, b.z); _q.identity(); _s.set(k, 0.3 + 0.7 * k, 0.9 * k);
      }
      _m.compose(_p, _q, _s);
      this.bars.setMatrixAt(i, _m);
      _c.copy(_cold).lerp(_hot, Math.min(1, (b.heat - 0.5) / 1.1));
      this.bars.setColorAt(i, _c);
    }
  }

  private meltTick() {
    const sun = this.sunFactor();
    for (const b of this.barList) {
      if (b.sold || b.melted) continue;
      b.left -= 0.012 * b.heat * sun;
      if (b.left <= 0) {
        b.left = 0; b.melted = true;
        this.game.hud.toast('BAR MELTED', 'That bar paid nothing - sell the hottest first');
        this.snd('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.5);
      }
    }
    this.refreshBars();
    if (this.barList.every((b) => b.sold || b.melted)) this.endMelt(this.sold >= N);
  }

  private snd(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, 1.2, CART_Z) }); } catch { /* audio optional */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > 300 * 300;
    this.group.visible = !far;
    if (far) return;
    if (!this.live && this.game.time >= this.nextMelt) this.startMelt();

    if (this.live) {
      this.meltT += Math.min(dt, 0.05);
      this.meltAcc += Math.min(dt, 0.05);
      if (this.meltAcc >= 1) { this.meltAcc -= 1; this.meltTick(); }
      if (this.live) this.game.frameBlips.push(this.blip);
      if (this.live && this.meltT >= DURATION) this.endMelt(this.sold >= N);
      if (this.live) {
        const b = this.hottestRemaining();
        this.setHud(b ? `Sell the hottest bar - ${Math.ceil(b.left * 100)}% left, ${Math.ceil(DURATION - this.meltT)}s` : `All bars sold - ${this.sold} of ${N}`);
      }
    } else {
      this.setHud('');
    }

    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    if (!interact || this.game.player.vehicle || this.game.dead) return;
    const nearCart = (p.x - CX) ** 2 + (p.z - CART_Z) ** 2 < 22.5;
    if (this.live && nearCart) {
      const b = this.hottestRemaining();
      if (b) interact.offer({ id: 'ice-cart-sell', x: CX, y: 1, z: CART_Z, r: 4.5, priority: 5, hold: 1,
        label: `Sell hottest bar - ${Math.ceil(b.left * 100)}% left${b.heat >= 1.4 ? ' - double pay' : ''}`, act: () => this.sellHottest() });
    } else if (!this.live && nearCart) {
      interact.offer({ id: 'ice-cart-next', x: CX, y: 1, z: CART_Z, r: 4.5, priority: 3,
        label: 'Start a melt now', act: () => this.startMelt() });
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, sold: this.sold, melted: this.barList.filter((b) => b.melted).length, meltT: Math.round(this.meltT), nextMeltIn: Math.max(0, Math.round(this.nextMelt - this.game.time)) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.folk?.dispose();
    this.bars.dispose();
    this.ring.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).iceCartMelt;
  }
}

if (!inst.hasKind('ice-bar')) {
  const main = coloured(new THREE.BoxGeometry(0.55, 0.34, 0.9), 0xffffff).toNonIndexed();
  const drip = coloured(new THREE.BoxGeometry(0.4, 0.14, 0.3), 0xdff4ff).toNonIndexed();
  drip.translate(0, -0.22, 0);
  const geo = mergeGeometries([main, drip], false);
  if (geo) {
    const barMat = mats.unique({ color: 0xbfeaff, roughness: 0.12, metalness: 0.05, emissive: 0x66ccff, emissiveIntensity: 0.22 });
    inst.defineKind('ice-bar', geo, barMat);
  }
}
