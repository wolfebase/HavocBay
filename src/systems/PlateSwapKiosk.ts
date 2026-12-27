/**
 * S576 [W4] - Plate Swap Kiosks: new plate, new you.
 * Six sidewalk kiosks. Pull up in a car, hold to confirm, pay PAY.petty and
 * the car gets a fresh original Havoc Bay plate. While wanted, a swap sheds
 * exactly one star - but only if no cop is within 30 m or watching. Under a
 * cop's nose the swap fails loudly and a star is added instead. 3 swaps a
 * day, persisted in localStorage 'havocbay-plates'. Plates are baked into
 * the shared car atlas, so the new plate lives on vehicle.userData.plate
 * (the kiosk sign boards + HUD show it) alongside the heat effect.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const KIOSKS: readonly (readonly [number, number])[] = [
  [12.6, 30], [-123, -49], [123, 287], [205, 410], [314, 480], [-369, -41],
];
const PITCH = 82;
const OFFER_DIST = 6;
const COP_DIST = 30;
const DAILY_LIMIT = 3;
const HOLD_S = 2;
const STORE_KEY = 'havocbay-plates';
const PLATE_LETTERS = 'ABCDEFGHJKLMNPRSTUVWXYZ';

function facing(x: number, z: number): number {
  const dx = x - Math.round(x / PITCH) * PITCH;
  const dz = z - Math.round(z / PITCH) * PITCH;
  if (Math.abs(dx) > Math.abs(dz)) return dx > 0 ? -Math.PI / 2 : Math.PI / 2;
  return dz > 0 ? Math.PI : 0;
}

function colouredBox(parts: THREE.BufferGeometry[], w: number, h: number, d: number, color: number,
  lx: number, ly: number, lz: number, rotY: number, x: number, z: number): void {
  const geo = new THREE.BoxGeometry(w, h, d);
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  const m = new THREE.Matrix4().makeRotationY(rotY).setPosition(x, 0, z)
    .multiply(new THREE.Matrix4().setPosition(lx, ly, lz));
  geo.applyMatrix4(m);
  parts.push(geo);
}

interface WantedLike {
  level: number; heat?: number; units: { car: { position: THREE.Vector3 }; sees: boolean }[];
  addHeat(h: number): void;
}

export class PlateSwapKiosk implements System {
  private game: Game;
  private group = new THREE.Group();
  private rings: InstHandle[] = [];
  private screenMat: THREE.MeshStandardMaterial;
  private signMat: THREE.MeshBasicMaterial | null = null;
  private signTex: THREE.CanvasTexture;
  private signCv: HTMLCanvasElement;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private acc = 0; private prevH = -1; private lastDayReset = -1e9;
  private swapsToday = 0; private totalSwaps = 0;
  private platesIssued: string[] = [];
  private flashT = 0; private flashIdx = -1;
  private lastPlate = 'HB·000·AAA';
  private disposed = false;

  constructor(game: Game) {
    this.game = game;
    (game as any).plateSwap = this;
    this.group.name = 'plate-swap-kiosks';
    this.load();
    this.signCv = document.createElement('canvas');
    this.signCv.width = 512; this.signCv.height = 128;
    this.signTex = new THREE.CanvasTexture(this.signCv);
    this.signTex.colorSpace = THREE.SRGBColorSpace;
    this.screenMat = mats.unique({ color: 0x062a33, emissive: 0x39e6ff, emissiveIntensity: 1.1, roughness: 0.3, metalness: 0.2 });
    this.build();
    this.drawSign(this.lastPlate);
    this.rings = KIOSKS.map(([x, z]) => inst.add('ring', { x, y: 0.06, z, scale: 2.2, color: 0x39e6ff, owner: this.group }));
    this.game.gfx.scene.add(this.group);
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 15px Rajdhani,sans-serif;color:#8ef2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
  }

  private build(): void {
    const parts: THREE.BufferGeometry[] = [];
    const screens: THREE.BufferGeometry[] = [];
    for (const [x, z] of KIOSKS) {
      const r = facing(x, z);
      colouredBox(parts, 1.5, 0.22, 1.1, 0x3a4046, 0, 0.11, 0, r, x, z); // plinth
      colouredBox(parts, 0.95, 1.7, 0.6, 0x2b3a42, 0, 1.07, 0, r, x, z); // cabinet
      colouredBox(parts, 1.15, 0.2, 0.78, 0x1c262d, 0, 2.0, 0, r, x, z); // hood
      colouredBox(parts, 1.15, 0.09, 0.78, 0xffd166, 0, 1.92, 0, r, x, z); // stripe
      colouredBox(parts, 0.95, 0.14, 0.62, 0x11161a, 0, 0.42, 0, r, x, z); // slot band
      colouredBox(parts, 0.14, 0.7, 0.14, 0x8a929a, -0.75, 0.35, 0.35, r, x, z); // bollards
      colouredBox(parts, 0.14, 0.7, 0.14, 0x8a929a, 0.75, 0.35, 0.35, r, x, z);
      // screen on the road-facing side (+z local)
      const sg = new THREE.BoxGeometry(0.62, 0.72, 0.05);
      const m = new THREE.Matrix4().makeRotationY(r).setPosition(x, 0, z)
        .multiply(new THREE.Matrix4().setPosition(0, 1.28, 0.34));
      sg.applyMatrix4(m);
      screens.push(sg);
    }
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = 'plate-kiosks';
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sm = mergeGeometries(screens.map((p) => p.toNonIndexed()), false);
    if (sm) {
      const mesh = new THREE.Mesh(sm, this.screenMat);
      mesh.castShadow = false; mesh.name = 'plate-kiosk-screens';
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const signMat = mats.uniqueBasic({ map: this.signTex });
    this.signMat = signMat;
    for (const [x, z] of KIOSKS) {
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.375), signMat);
      sign.position.set(x, 2.42, z);
      sign.rotation.y = facing(x, z);
      sign.castShadow = false; sign.name = 'plate-kiosk-sign';
      this.group.add(sign);
    }
  }

  private drawSign(plate: string): void {
    const g = this.signCv.getContext('2d');
    if (!g) return;
    g.fillStyle = '#0b1620'; g.fillRect(0, 0, 512, 128);
    g.strokeStyle = '#39e6ff'; g.lineWidth = 5; g.strokeRect(4, 4, 504, 120);
    g.fillStyle = '#8ef2ff'; g.font = '900 34px Rajdhani, Arial, sans-serif'; g.textAlign = 'center';
    g.fillText('PLATE SWAP', 256, 46);
    g.fillStyle = '#ffd166'; g.font = 'bold 38px monospace';
    g.fillText(plate, 256, 98);
    this.signTex.needsUpdate = true;
  }

  private wanted(): WantedLike | undefined { return (this.game as any).wanted as WantedLike | undefined; }

  private copWatching(): boolean {
    const pp = this.game.player.position;
    const w = this.wanted();
    if (w) for (const u of w.units) {
      if (u.sees) return true;
      const dx = u.car.position.x - pp.x, dz = u.car.position.z - pp.z;
      if (dx * dx + dz * dz < COP_DIST * COP_DIST) return true;
    }
    for (const v of this.game.vehicles) {
      if (v.kind !== 'police' || v.destroyed) continue;
      const dx = v.position.x - pp.x, dz = v.position.z - pp.z;
      if (dx * dx + dz * dz < COP_DIST * COP_DIST) return true;
    }
    return false;
  }

  /** Move heat so the star level becomes `target` (clamped 0..5), using the real level formula. */
  private setLevel(target: number): void {
    const w = this.wanted(); if (!w || typeof w.addHeat !== 'function') return;
    const t = Math.max(0, Math.min(5, target));
    const heatTarget = t === 0 ? 0 : t * 100 - 20;
    const cur = typeof w.heat === 'number' ? w.heat : (w.level ?? 0) * 100;
    if (heatTarget !== cur) w.addHeat(heatTarget - cur);
  }

  private newPlate(): string {
    let p = '';
    do {
      p = 'HB·' + Math.floor(100 + Math.random() * 900) + '·'
        + PLATE_LETTERS[Math.floor(Math.random() * PLATE_LETTERS.length)]
        + PLATE_LETTERS[Math.floor(Math.random() * PLATE_LETTERS.length)]
        + PLATE_LETTERS[Math.floor(Math.random() * PLATE_LETTERS.length)];
    } while (this.platesIssued.includes(p));
    return p;
  }

  private load(): void {
    try {
      const s = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}');
      if (s.date === new Date().toDateString()) this.swapsToday = Math.max(0, Math.min(DAILY_LIMIT, Number(s.today) || 0));
      this.totalSwaps = Math.max(0, Number(s.total) || 0);
      if (Array.isArray(s.plates)) this.platesIssued = s.plates.filter((p: unknown) => typeof p === 'string').slice(-40);
      if (typeof s.last === 'string') this.lastPlate = s.last;
    } catch { /* first run / private mode */ }
  }

  private save(): void {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        date: new Date().toDateString(), today: this.swapsToday, total: this.totalSwaps,
        plates: this.platesIssued.slice(-40), last: this.lastPlate,
      }));
    } catch { /* private mode */ }
  }

  private swap(idx: number): void {
    if (this.disposed) return;
    const g = this.game, v = g.player.vehicle;
    if (!v || g.dead) return;
    if (Math.abs(v.speed) > 3) { g.hud.toast('PLATE SWAP', 'Slow down first'); return; }
    if (this.swapsToday >= DAILY_LIMIT) { g.hud.toast('PLATE SWAP', 'Daily limit reached - come back tomorrow'); return; }
    if (Math.floor(g.player.cash) < PAY.petty) { g.hud.toast('PLATE SWAP', `${PAY.petty} dollars needed`); return; }
    const w = this.wanted();
    if (this.copWatching()) {
      this.flashT = 1.4; this.flashIdx = idx;
      if (w) this.setLevel((w.level ?? 0) + 1);
      g.shake = Math.max(g.shake, 0.25);
      g.hud.toast('SPOTTED BY A COP', 'Swap failed - a star was added');
      (g as any).audio?.play('/assets/audio/kenney-interface-sounds/negative_001.ogg', { volume: 0.6, position: v.position });
      return;
    }
    g.bus.emit('cash', { amount: -PAY.petty, reason: 'plate swap' });
    const plate = this.newPlate();
    v.userData.plate = plate;
    this.platesIssued.push(plate);
    this.lastPlate = plate;
    this.swapsToday++; this.totalSwaps++;
    this.save();
    this.drawSign(plate);
    const hadHeat = !!w && w.level > 0;
    if (hadHeat) this.setLevel(w!.level - 1);
    g.hud.toast('PLATES SWAPPED', hadHeat ? `${plate} - one star gone` : `New plate ${plate}`);
    (g as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: v.position });
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number): void {
    const cam = this.game.gfx.camera.position;
    let anyNear = false;
    for (const [x, z] of KIOSKS) {
      const dx = cam.x - x, dz = cam.z - z;
      if (dx * dx + dz * dz < 320 * 320) { anyNear = true; break; }
    }
    this.group.visible = anyNear;
    if (this.flashT > 0) {
      this.flashT -= dt;
      const hot = this.flashT > 0;
      this.screenMat.emissive.setHex(hot ? 0xff2233 : 0x39e6ff);
      this.screenMat.emissiveIntensity = hot ? 2.2 : 1.1;
      if (this.flashIdx >= 0 && this.rings[this.flashIdx]) {
        this.rings[this.flashIdx].setColor(hot ? 0xff3344 : 0x39e6ff);
        this.rings[this.flashIdx].set(KIOSKS[this.flashIdx][0], 0.06, KIOSKS[this.flashIdx][1], hot ? 2.8 : 2.2);
      }
    }
    // 1 Hz: in-game day rollover (hour crossing 6 forward, guarded vs showreel jumps)
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      const h = this.game.gfx.timeOfDay;
      if (this.prevH >= 0 && this.prevH < 6 && h >= 6 && this.game.time - this.lastDayReset > 300) {
        this.lastDayReset = this.game.time;
        if (this.swapsToday > 0) { this.swapsToday = 0; this.save(); }
      }
      this.prevH = h;
    }
    const p = this.game.player;
    const v = p.vehicle;
    let hudText = '';
    if (!this.game.dead && v && !v.destroyed) {
      for (let i = 0; i < KIOSKS.length; i++) {
        const [x, z] = KIOSKS[i];
        const dx = v.position.x - x, dz = v.position.z - z;
        const d2 = dx * dx + dz * dz;
        const ring = this.rings[i];
        if (ring) {
          ring.setVisible(d2 < 900);
          if (d2 < 900 && this.flashT <= 0) ring.set(x, 0.06, z, 2.2 + (d2 < 36 ? Math.sin(this.game.time * 5) * 0.25 + 0.25 : 0));
        }
        if (d2 < OFFER_DIST * OFFER_DIST) {
          const w = this.wanted();
          const watched = this.copWatching();
          const cur = typeof v.userData.plate === 'string' ? v.userData.plate : 'factory plate';
          hudText = `Plate: ${cur} · Swaps today ${this.swapsToday}/${DAILY_LIMIT}`;
          const label = this.swapsToday >= DAILY_LIMIT ? 'Daily plate limit reached'
            : watched ? 'Swap plate - a cop is watching!'
            : w && w.level > 0 ? `Swap plate - ${PAY.petty} dollars -1 star`
            : `Swap plate - ${PAY.petty} dollars`;
          const interact = (this.game as any).interact;
          if (interact && typeof interact.offer === 'function') {
            interact.offer({ id: 'plate-swap-' + i, x, y: 1.3, z, r: OFFER_DIST, priority: 4,
              hold: HOLD_S, vehicleOk: true, label, act: () => this.swap(i) });
          }
          break;
        }
      }
    } else {
      for (const r of this.rings) r.setVisible(false);
    }
    this.setHud(hudText);
    for (const [x, z] of KIOSKS) this.game.frameBlips.push({ x, z, color: '#39e6ff', size: 7 });
  }

  debug() {
    return { active: !!this.game.player.vehicle, visible: this.group.visible, kiosks: KIOSKS.length, swaps: this.totalSwaps, today: this.swapsToday };
  }

  dispose(): void {
    this.disposed = true;
    for (const r of this.rings) r.remove();
    this.rings = [];
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    this.screenMat.dispose();
    this.signMat?.dispose();
    this.signTex.dispose();
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).plateSwap;
  }
}
