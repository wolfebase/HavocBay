import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -264, CZ = 480; // pavement of street z 492: everything stays north of the road edge (z 483)
const NEAR = 300;
const OPEN_H = 9, CLOSE_H = 17;
const SHIFT_TIME = 240;
const N_TX = 4;
const CENTRE = 0.22;
const MISS_PENALTY = 10;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

interface Tx { x: number; z: number; fixed: boolean }

export class AntennaShift implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private mastPivot = new THREE.Group();
  private mastMesh: THREE.Mesh | null = null;
  private lightMat = mats.uniqueBasic({ color: 0xff4444 });
  private geos: THREE.BufferGeometry[] = [];
  private txBatch: InstBatch | null = null;
  private poleBatch: InstBatch | null = null;
  private ring: InstHandle | null = null;
  private orb: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private disposed = false;
  private active = false;
  private remaining = 0;
  private idx = 0;
  private fixedCount = 0;
  private windAmp = 0.6;
  private gust = 0;
  private tickAcc = 0;
  private shownTarget = -1;
  private shownCentre = false;
  private best = 0;

  constructor(private game: Game) {
    (game as any).antennaShift = this;
    this.group.name = 'antenna-shift';
    this.game.gfx.scene.add(this.group);
    this.mastPivot.position.set(CX, 0, CZ);
    this.mastPivot.userData.noBatch = true;
    this.group.add(this.mastPivot);
    this.buildStatic();
    this.buildMast();
    this.buildDressing();
    this.txBatch = inst.batch('box', N_TX, { owner: this.group, base: new THREE.Matrix4().makeScale(1.3, 1.5, 0.9), color: 0xff5544 });
    this.poleBatch = inst.batch('pole', N_TX, { owner: this.group, base: new THREE.Matrix4().makeScale(0.12, 2.4, 0.12), color: 0x9aa4ad });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.orb = inst.add('orb', { x: CX, y: 2.2, z: CZ, scale: 0.35, color: 0xffd23f, owner: this.group });
    this.ring.setVisible(false); this.orb.setVisible(false);
    this.resetTargets(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stopShift(false); });
    try { const s = JSON.parse(localStorage.getItem('havocbay-antenna-best') ?? '{}'); this.best = Number(s.best) || 0; } catch { /* first run */ }
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'antenna', name: 'ANTENNA', glyph: 'A', bg: '#b8860b',
      rows: () => [
        { t: 'Antenna Shift', s: this.active ? `Fix ${this.fixedCount}/4 - ${Math.ceil(this.remaining)}s left` : this.isOpen() ? 'Open 09:00-17:00 - fix 4 transmitters on sway centre' : 'Closed - opens 09:00', c: '#ffd23f' },
        { t: 'Best shift', s: `${this.best} fixes`, c: '#ffd23f' },
      ],
    });
  }

  private txs: Tx[] = [
    { x: CX - 8, z: CZ - 6, fixed: false },
    { x: CX + 8, z: CZ - 6, fixed: false },
    { x: CX - 8, z: CZ - 1, fixed: false },
    { x: CX + 8, z: CZ - 1, fixed: false },
  ];

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  busy(): boolean { return this.active; }

  private pushPart(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, x: number, y: number, z: number, color: number, rx = 0, ry = 0, rz = 0) {
    geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz);
    geo.translate(x, y, z);
    const n = geo.attributes.position.count;
    const arr = new Float32Array(n * 3); const col = new THREE.Color(color);
    for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
    geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    parts.push(geo);
  }

  private mergedMesh(parts: THREE.BufferGeometry[], roughness: number, metalness: number): THREE.Mesh | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return null;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness, metalness }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    return mesh;
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    this.pushPart(parts, new THREE.BoxGeometry(20, 0.14, 9).toNonIndexed(), CX, 0.07, CZ - 3, 0x4a4f55);
    this.pushPart(parts, new THREE.BoxGeometry(4.4, 0.8, 4.4).toNonIndexed(), CX, 0.4, CZ - 3, 0x6b7078);
    this.pushPart(parts, new THREE.BoxGeometry(3.2, 0.4, 3.2).toNonIndexed(), CX, 1.0, CZ - 3, 0x2e3338);
    for (let i = 0; i < 3; i++) this.pushPart(parts, new THREE.CylinderGeometry(0.55, 0.55, 0.7, 10).toNonIndexed(), CX - 6 + i * 3, 0.35, CZ - 6, 0x8a6a40);
    for (let i = 0; i < 4; i++) this.pushPart(parts, new THREE.BoxGeometry(0.9, 0.9, 0.9).toNonIndexed(), CX - 10 + i * 0.4, 0.45 + i * 0.02, CZ - 8.5, i % 2 ? 0x7a5a32 : 0x8a6a40);
    const mesh = this.mergedMesh(parts, 0.85, 0.2);
    if (mesh) { mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.group.add(mesh); }
  }

  private buildMast() {
    const parts: THREE.BufferGeometry[] = [];
    const H = 22;
    this.pushPart(parts, new THREE.CylinderGeometry(0.22, 0.5, H, 8).toNonIndexed(), 0, H / 2, 0, 0x9aa4ad);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      const lx = Math.cos(a) * 1.5, lz = Math.sin(a) * 1.5;
      const leg = new THREE.BoxGeometry(0.16, H, 0.16).toNonIndexed();
      leg.rotateZ(0.055 * Math.cos(a)); leg.rotateX(-0.055 * Math.sin(a));
      this.pushPart(parts, leg, lx * 0.45, H / 2, lz * 0.45, 0x7d8791);
      void lx; void lz;
    }
    for (let y = 4; y <= 20; y += 4) {
      this.pushPart(parts, new THREE.BoxGeometry(2.6 - y * 0.04, 0.14, 0.14).toNonIndexed(), 0, y, 0, 0x5d676f);
      this.pushPart(parts, new THREE.BoxGeometry(0.14, 0.14, 2.6 - y * 0.04).toNonIndexed(), 0, y, 0, 0x5d676f);
      this.pushPart(parts, new THREE.BoxGeometry(0.1, 3.9, 0.1).toNonIndexed(), 0.95 - y * 0.015, y + 2, 0, 0x6b757d, 0, 0, 0.12);
      this.pushPart(parts, new THREE.BoxGeometry(0.1, 3.9, 0.1).toNonIndexed(), -0.95 + y * 0.015, y + 2, 0, 0x6b757d, 0, 0, -0.12);
    }
    this.pushPart(parts, new THREE.CylinderGeometry(1.25, 1.25, 0.16, 14).toNonIndexed(), 0, H - 1.2, 0, 0xd8dde2, 1.1);
    this.pushPart(parts, new THREE.CylinderGeometry(0.06, 0.06, 2.4, 6).toNonIndexed(), 0, H + 1, 0, 0x555e66);
    this.pushPart(parts, new THREE.BoxGeometry(0.5, 0.5, 0.5).toNonIndexed(), 0, 2.2, 0, 0xffb347);
    const mesh = this.mergedMesh(parts, 0.45, 0.7);
    if (mesh) { mesh.castShadow = false; this.mastMesh = mesh; this.mastPivot.add(mesh); }
    const beacon = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.35, 0.35), this.lightMat);
    beacon.position.set(0, H + 2.2, 0); beacon.castShadow = false;
    this.mastPivot.add(beacon);
  }

  private buildDressing() {
    props.add(this.group, 'lamp', { x: CX - 7, z: CZ - 4, color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 3, z: CZ - 4, color: 0xffd23f });
    props.add(this.group, 'pallets', { x: CX + 6, z: CZ - 1.5, rotY: 0.35, color: 0xc98a3a });
    props.add(this.group, 'crates', { x: CX - 6.5, z: CZ - 1.5, rotY: -0.25, color: 0xd8a24a });
    props.add(this.group, 'floodlight', { x: CX - 11, z: CZ - 1, rotY: 0.5, color: 0x9adfff });
    props.add(this.group, 'neon', { x: CX - 3, y: 4.2, z: CZ - 7.5, text: 'SIGNAL', color: 0x35e0ff });
  }

  private resetTargets(show: boolean) {
    for (let i = 0; i < N_TX; i++) {
      this.txs[i].fixed = false;
      _m.makeTranslation(this.txs[i].x, 0.75, this.txs[i].z);
      this.txBatch?.setMatrixAt(i, _m);
      _m.makeTranslation(this.txs[i].x, 1.5, this.txs[i].z);
      this.poleBatch?.setMatrixAt(i, _m);
    }
    if (this.txBatch) for (let i = 0; i < N_TX; i++) this.txBatch.setColorAt(i, _c.set(0xff5544));
    this.idx = 0; this.fixedCount = 0; this.shownTarget = -1;
    if (this.ring && this.orb) { this.ring.setVisible(false); this.orb.setVisible(false); }
    void show;
  }

  private markTarget() {
    if (!this.active || this.idx >= N_TX) { this.ring?.setVisible(false); this.orb?.setVisible(false); return; }
    if (this.shownTarget === this.idx) return;
    this.shownTarget = this.idx;
    const t = this.txs[this.idx];
    this.ring?.set(t.x, 0.06, t.z, 2.2); this.ring?.setColor(0xffd23f); this.ring?.setVisible(true);
    this.orb?.set(t.x, 2.6, t.z, 0.35); this.orb?.setColor(0xffd23f); this.orb?.setVisible(true);
    this.blip.x = t.x; this.blip.z = t.z;
  }

  private swayValue(t: number): number {
    return (Math.sin(t * 1.05) * 0.72 + Math.sin(t * 2.31 + 1.3) * 0.28) * this.windAmp + this.gust * Math.sin(t * 0.53 + 2.1) * 0.5;
  }

  private startShift() {
    if (this.active || !this.isOpen() || this.disposed) return;
    this.active = true; this.remaining = SHIFT_TIME;
    this.resetTargets(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'antenna-shift', text: 'Fix 4 transmitters on sway centre' });
    this.game.hud.toast('SHIFT STARTED', 'Fix 4 transmitters when the mast passes centre');
    this.announce('start');
  }

  private finishShift(ok: boolean) {
    const fixed = this.fixedCount;
    this.active = false;
    this.ring?.setVisible(false); this.orb?.setVisible(false);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'antenna-shift' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'antenna shift bonus' });
      this.game.hud.toast('SHIFT COMPLETE', `All 4 fixed - bonus ${PAY.gig} dollars`);
      if (fixed > this.best) { this.best = fixed; try { localStorage.setItem('havocbay-antenna-best', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
    } else {
      this.game.hud.toast('SHIFT FAILED', `${fixed} of 4 fixed`);
    }
    this.setHud('');
  }

  private stopShift(_ok = false) { if (this.active) this.finishShift(false); else this.setHud(''); }

  private attemptFix() {
    if (!this.active || this.idx >= N_TX) return;
    const sway = Math.abs(this.swayValue(this.game.time));
    if (sway <= CENTRE) {
      const t = this.txs[this.idx];
      t.fixed = true; this.fixedCount++;
      this.txBatch?.setColorAt(this.idx, _c.set(0x3cdc5a));
      this.poleBatch?.setColorAt(this.idx, _c.set(0x3cdc5a));
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'transmitter fix' });
      this.game.hud.toast('FIXED ON CENTRE', `+${PAY.job} dollars`);
      this.announce('fix');
      this.idx++;
      this.shownTarget = -1;
      if (this.idx >= N_TX) { this.finishShift(true); return; }
      this.markTarget();
    } else {
      this.remaining = Math.max(0, this.remaining - MISS_PENALTY);
      this.game.hud.toast('GUST MISS', `Mast was off centre - ${MISS_PENALTY}s lost`);
      this.announce('miss');
      if (this.remaining <= 0) this.finishShift(false);
    }
  }

  private announce(kind: 'start' | 'fix' | 'miss') {
    const audio = (this.game as any).audio;
    if (audio?.play) {
      try { audio.play(kind === 'miss' ? '/assets/audio/kenney-interface-sounds/error_001.ogg' : '/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* sound optional */ }
    }
    const m = (this.game as any).music as { available?: boolean; duck?: (db: number, s: number) => void } | undefined;
    if (m?.available && m.duck) { try { m.duck(kind === 'miss' ? 6 : 3, 0.8); } catch { /* music optional */ } }
  }

  private refreshWind() {
    let amp = 0.55, gust = 0;
    try {
      const w = (this.game as any).weather;
      if (w) {
        const wind: THREE.Vector3 | undefined = w.wind;
        if (wind) amp = Math.min(1.5, Math.max(0.35, Math.hypot(wind.x, wind.z) / 7));
        const curWind = typeof w.cur?.wind === 'number' ? w.cur.wind : 0.3;
        gust = Math.max(0, Math.min(1, (curWind - 0.3) * 1.2));
      }
    } catch { /* local mast fallback */ }
    this.windAmp = amp; this.gust = gust;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    this.tickAcc += d;
    if (this.tickAcc >= 1) { this.tickAcc = 0; this.refreshWind(); }
    const t = this.game.time;
    const s1 = this.swayValue(t);
    const s2 = (Math.sin(t * 0.83 + 2.2) * 0.7 + Math.sin(t * 1.7 + 0.4) * 0.3) * this.windAmp;
    this.mastPivot.rotation.z = s1 * 0.055;
    this.mastPivot.rotation.x = s2 * 0.055;
    this.lightMat.color.setHex(Math.sin(t * 3) > 0 ? 0xff4444 : 0x661111);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (this.active) {
      this.remaining -= d;
      if (this.remaining <= 0) { this.finishShift(false); return; }
      this.markTarget();
      const target = this.txs[this.idx];
      if (target && onFoot && (p.x - target.x) ** 2 + (p.z - target.z) ** 2 < 16) {
        const centre = Math.abs(s1) <= CENTRE;
        (this.game as any).interact?.offer({
          id: 'antenna-fix', x: target.x, y: 1, z: target.z, r: 4, priority: 4,
          label: centre ? 'Fix transmitter - ON CENTRE' : 'Fix transmitter - wait for centre',
          act: () => this.attemptFix(),
        });
      }
      if (this.shownCentre !== (Math.abs(s1) <= CENTRE)) {
        this.shownCentre = Math.abs(s1) <= CENTRE;
        this.ring?.setColor(this.shownCentre ? 0x3cdc5a : 0xffd23f);
        this.orb?.setColor(this.shownCentre ? 0x3cdc5a : 0xffd23f);
      }
      this.setHud(`ANTENNA ${this.fixedCount}/4 - ${Math.ceil(this.remaining)}s - ${Math.abs(s1) <= CENTRE ? 'CENTRE!' : 'WAIT FOR CENTRE'}`);
      this.game.frameBlips.push(this.blip);
    } else {
      this.setHud('');
      if (onFoot && this.isOpen() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 25) {
        (this.game as any).interact?.offer({
          id: 'antenna-start', x: CX, y: 1, z: CZ, r: 5, priority: 3,
          label: `Start antenna shift - 4 fixes, ${PAY.job} dollars each`,
          act: () => this.startShift(),
        });
        this.blip.x = CX; this.blip.z = CZ;
        this.game.frameBlips.push(this.blip);
      }
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, fixed: this.fixedCount, remaining: Math.ceil(this.remaining), windAmp: this.windAmp, open: this.isOpen() };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.lightMat.dispose();
    this.txBatch?.dispose(); this.poleBatch?.dispose();
    this.ring?.remove(); this.orb?.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).antennaShift;
  }
}
