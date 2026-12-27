/**
 * S884 - Getaway Garage Swap: new plates, new paint, no heat.
 * At the Bayside Customs bay (-233, 152), while wanted >= 2, pull up in
 * your own car and launder it in 45 seconds: hold to swap plates, hold to
 * respray, hold to wipe the tracker. Finish all three and a star falls
 * (addHeat(-100)) with PAY.job; run out of time and heat rises 0.5 star.
 * PlateSwapKiosk and ModShop expose no public swap/respray entry point
 * (their handlers are private), so this feature checks for an optional
 * public method via game.feature(...) and falls back to applying the
 * change directly to the vehicle: userData.plate and bodyMat.color.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const GX = -233, GZ = 152; // pavement: 13 m east of street x=-246, 12 m north of street z=164
const SWAP_S = 45;
const OFFER_R = 9;
const STAY_R = 14;
const HOLD_S = 1;
const PLATE_LETTERS = 'ABCDEFGHJKLMNPRSTUVWXYZ';
const PAINTS = [0x1f6fd8, 0xd83a2e, 0x2ea86a, 0xe6c832, 0x8e44ad, 0xe67e22, 0x111418, 0xdfe6ea];

interface WantedLike { level: number; addHeat(h: number): void }

const STAGES = ['Swap plates', 'Respray the car', 'Wipe the tracker'] as const;

export class GetawayGarageSwap implements System {
  static anchor = { x: GX, z: GZ, r: 60 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private beam: InstHandle;
  private signTex: THREE.CanvasTexture;
  private signMat: THREE.MeshBasicMaterial;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: GX, z: GZ, color: '#ff5a3c', size: 9 };
  private state: 'idle' | 'swapping' = 'idle';
  private stage = 0;
  private timeLeft = 0;
  private vehicle: Vehicle | null = null;
  private plate = '';
  private paint = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).getawayGarageSwap = this;
    this.group.name = 'getaway-garage-swap';
    this.game.gfx.scene.add(this.group);
    this.signTex = new THREE.CanvasTexture(this.makeSign());
    this.signTex.colorSpace = THREE.SRGBColorSpace;
    this.signMat = mats.uniqueBasic({ map: this.signTex });
    this.build();
    this.ring = inst.add('ring', { x: GX, y: 0.06, z: GZ, scale: 3.2, color: 0xff5a3c, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: GX, y: 0, z: GZ, sx: 1.6, sy: 26, sz: 1.6, color: 0xff5a3c, owner: this.group, visible: false });
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffb08a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      d.style.display = 'none';
      game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.abort(); });
  }

  private makeSign(): HTMLCanvasElement {
    const cv = document.createElement('canvas');
    cv.width = 512; cv.height = 128;
    const g = cv.getContext('2d');
    if (g) {
      g.fillStyle = '#160a06'; g.fillRect(0, 0, 512, 128);
      g.strokeStyle = '#ff5a3c'; g.lineWidth = 5; g.strokeRect(4, 4, 504, 120);
      g.fillStyle = '#ff8a66'; g.font = '900 42px Rajdhani, Arial, sans-serif'; g.textAlign = 'center';
      g.fillText('GETAWAY SWAP', 256, 52);
      g.fillStyle = '#ffe0c8'; g.font = 'bold 30px Rajdhani, Arial, sans-serif';
      g.fillText('PLATES - PAINT - WIPE', 256, 100);
    }
    return cv;
  }

  private build(): void {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, color: number) => {
      const geo = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      const c = new THREE.Color(color);
      const n = geo.attributes.position.count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      geo.translate(x, y, z);
      parts.push(geo);
    };
    // Workbench + plate rack along the bay's east side, spray booth
    // partition, lift frame and tracker bin - dressing only; the bay
    // shell itself belongs to ModShop.
    add(1.2, 0.95, 3.4, GX + 6.4, 0.48, GZ - 1, 0x5a4a38);   // workbench
    add(1.0, 0.08, 3.0, GX + 6.4, 1.0, GZ - 1, 0x8a7a5a);     // bench top
    add(1.8, 1.7, 0.12, GX + 6.2, 0.85, GZ - 4.6, 0x3a4046);  // plate rack
    add(0.5, 0.4, 0.5, GX + 6.3, 0.2, GZ - 4.2, 0xdfe6ea);    // spare plates
    add(0.5, 0.4, 0.5, GX + 6.3, 0.62, GZ - 4.2, 0x1f6fd8);
    add(0.5, 0.4, 0.5, GX + 6.3, 0.2, GZ - 3.4, 0xd83a2e);
    // Spray booth as an east-west partition (north side, clear of both streets).
    add(0.3, 3.6, 0.3, GX - 4, 1.8, GZ - 1.2, 0x8a929a);     // booth posts
    add(0.3, 3.6, 0.3, GX + 4, 1.8, GZ - 1.2, 0x8a929a);
    add(8.0, 3.4, 0.06, GX, 1.7, GZ - 1.2, 0x2a4a55);        // booth curtain
    add(0.3, 1.0, 0.3, GX - 2, 0.5, GZ - 3.4, 0x7a2a22);      // tracker bin
    add(1.1, 0.15, 3.6, GX, 0.08, GZ + 2.4, 0xd8b13a);       // lift pad strip
    add(0.12, 0.5, 0.12, GX - 2.6, 0.25, GZ - 3, 0xb9c0c7);
    add(0.12, 0.5, 0.12, GX + 2.6, 0.25, GZ - 3, 0xb9c0c7);
    add(0.12, 0.5, 0.12, GX - 2.6, 0.25, GZ + 3, 0xb9c0c7);
    add(0.12, 0.5, 0.12, GX + 2.6, 0.25, GZ + 3, 0xb9c0c7);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = 'getaway-swap-dressing';
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(7, 1.75), this.signMat);
    sign.position.set(GX, 4.9, GZ - 6.4);
    sign.castShadow = false; sign.name = 'getaway-swap-sign';
    this.group.add(sign);
  }

  private wanted(): WantedLike | undefined { return (this.game as any).wanted as WantedLike | undefined; }

  private nearGarage(v: Vehicle): boolean {
    const dx = v.position.x - GX, dz = v.position.z - GZ;
    return dx * dx + dz * dz < STAY_R * STAY_R;
  }

  private inStartSpot(v: Vehicle): boolean {
    const dx = v.position.x - GX, dz = v.position.z - GZ;
    return dx * dx + dz * dz < OFFER_R * OFFER_R;
  }

  private sound(name: string, vol: number): void {
    (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${name}`, { volume: vol, position: this.vehicle?.position });
  }

  private startSwap(): void {
    const v = this.game.player.vehicle;
    const w = this.wanted();
    if (this.state !== 'idle' || !v || v.destroyed || this.game.dead || !w || w.level < 2) return;
    if (Math.abs(v.speed) > 3) { this.game.hud.toast('GETAWAY SWAP', 'Pull into the bay and stop first'); return; }
    if (!this.inStartSpot(v)) return;
    this.vehicle = v; this.stage = 0; this.timeLeft = SWAP_S; this.state = 'swapping';
    this.plate = this.newPlate();
    this.paint = this.pickPaint(v);
    this.beam.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'getaway-garage-swap', text: 'Getaway swap - plates, paint, tracker in 45 seconds' });
    this.game.hud.toast('GETAWAY SWAP', '45 seconds - plates, paint, tracker. Go!');
    this.sound('bong_001.ogg', 0.55);
  }

  private newPlate(): string {
    return 'HB·' + Math.floor(100 + Math.random() * 900) + '·'
      + PLATE_LETTERS[Math.floor(Math.random() * PLATE_LETTERS.length)]
      + PLATE_LETTERS[Math.floor(Math.random() * PLATE_LETTERS.length)]
      + PLATE_LETTERS[Math.floor(Math.random() * PLATE_LETTERS.length)];
  }

  private pickPaint(v: Vehicle): number {
    let cur = 0;
    try { cur = v.bodyMat?.color?.getHex?.() ?? 0; } catch { cur = 0; }
    const pool = PAINTS.filter((c) => Math.abs(c - cur) > 0x202020);
    return pool[Math.floor(Math.random() * pool.length)] ?? PAINTS[0];
  }

  private doStage(): void {
    const v = this.vehicle;
    if (this.state !== 'swapping' || !v || v.destroyed || this.game.player.vehicle !== v || !this.nearGarage(v)) return;
    if (Math.abs(v.speed) > 3) { this.game.hud.toast('GETAWAY SWAP', 'Stop the car to work on it'); return; }
    if (this.stage === 0) this.swapPlates(v);
    else if (this.stage === 1) this.respray(v);
    else this.wipeTracker(v);
    this.stage++;
    if (this.stage >= STAGES.length) this.finishSwap();
  }

  private swapPlates(v: Vehicle): void {
    const kiosk = this.game.feature('PlateSwapKiosk') as any;
    let done = false;
    if (kiosk && typeof kiosk.swapPlate === 'function') {
      try { kiosk.swapPlate(v, this.plate); done = true; } catch { done = false; }
    }
    if (!done) v.userData.plate = this.plate;
    this.game.hud.toast('PLATES SWAPPED', this.plate);
    this.sound('click_001.ogg', 0.5);
  }

  private respray(v: Vehicle): void {
    const shop = this.game.feature('ModShop') as any;
    let done = false;
    if (shop && typeof shop.respray === 'function') {
      try { shop.respray(v, this.paint); done = true; } catch { done = false; }
    }
    if (!done && !v.spec.fixedPaint) {
      try { v.bodyMat.color.set(this.paint); } catch { /* paint material swapped mid-load */ }
    }
    v.userData.garageSwapPaint = this.paint;
    v.userData.resprayed = this.game.time;
    this.game.hud.toast('RESPRAYED', 'Fresh paint - unrecognisable');
    this.sound('bong_001.ogg', 0.5);
  }

  private wipeTracker(v: Vehicle): void {
    v.userData.trackerWiped = true;
    v.userData.trackerId = null;
    (v as any).tracker = false;
    this.game.hud.toast('TRACKER WIPED', 'No more homing beacon');
    this.sound('click_001.ogg', 0.5);
  }

  private finishSwap(): void {
    const w = this.wanted();
    this.state = 'idle'; this.stage = 0; this.vehicle = null;
    this.beam.setVisible(false);
    if (w && w.level > 0) w.addHeat(-100);
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'getaway garage swap' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'getaway-garage-swap' });
    this.game.hud.toast('HEAT LAUNDERED', `One star gone - ${PAY.job} dollars`);
    this.sound('bong_001.ogg', 0.6);
  }

  private failSwap(): void {
    const w = this.wanted();
    this.state = 'idle'; this.stage = 0; this.vehicle = null;
    this.beam.setVisible(false);
    if (w) w.addHeat(50);
    this.game.bus.emit('mission', { kind: 'fail', id: 'getaway-garage-swap' });
    this.game.hud.toast('SCAN CAUGHT YOU', 'Out of time - heat up half a star');
    this.sound('negative_001.ogg', 0.6);
  }

  private abort(): void {
    if (this.state === 'idle') return;
    this.state = 'idle'; this.stage = 0; this.vehicle = null;
    this.beam.setVisible(false);
    this.setHud('');
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number): void {
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - GX) ** 2 + (cam.z - GZ) ** 2 < 320 * 320;
    this.group.visible = nearCam;
    if (!nearCam && this.state === 'idle') { this.setHud(''); this.ring.setVisible(false); return; }

    const w = this.wanted();
    const level = w?.level ?? 0;
    const v = this.game.player.vehicle;
    const eligible = !!v && !v.destroyed && !this.game.dead && level >= 2;

    if (this.state === 'swapping') {
      if (!v || v !== this.vehicle || v.destroyed || this.game.dead || !this.nearGarage(v)) { this.abort(); return; }
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.failSwap(); return; }
      this.ring.set(GX, 0.06, GZ, 3.2 + Math.sin(this.game.time * 6) * 0.3);
      this.ring.setColor(this.timeLeft < 10 ? 0xff2233 : 0xff5a3c);
      this.ring.setVisible(true);
      const secs = Math.ceil(this.timeLeft);
      this.setHud(`GETAWAY SWAP ${this.stage + 1}/3 - ${STAGES[this.stage]} - ${secs}s`);
      const interact = (this.game as any).interact;
      if (interact && typeof interact.offer === 'function' && this.nearGarage(v)) {
        interact.offer({
          id: 'getaway-swap-stage', x: v.position.x, y: 1, z: v.position.z, r: 8, priority: 7,
          hold: HOLD_S, vehicleOk: true, label: `${STAGES[this.stage]} - ${secs}s left`, act: () => this.doStage(),
        });
      }
      return;
    }

    // idle: show the ring only when the player could actually start
    this.ring.setVisible(eligible && !!v && this.inStartSpot(v));
    if (eligible && v && this.inStartSpot(v) && Math.abs(v.speed) <= 3) {
      const interact = (this.game as any).interact;
      if (interact && typeof interact.offer === 'function') {
        interact.offer({
          id: 'getaway-swap-start', x: GX, y: 1.3, z: GZ, r: OFFER_R, priority: 6,
          hold: HOLD_S, vehicleOk: true, label: `Getaway swap - plates, paint, tracker - ${PAY.job} dollars`, act: () => this.startSwap(),
        });
      }
      this.setHud(`Wanted ${level} - getaway swap ready in your car`);
    } else {
      this.setHud('');
    }
    if (level >= 2 && nearCam) this.game.frameBlips.push(this.blip);
  }

  busy(): boolean { return this.state === 'swapping'; }

  debug() {
    return {
      active: this.state === 'swapping',
      visible: this.group.visible,
      state: this.state,
      stage: this.stage,
      timeLeft: this.state === 'swapping' ? Math.max(0, Math.ceil(this.timeLeft)) : 0,
      wanted: this.wanted()?.level ?? 0,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.abort();
    this.ring?.remove();
    this.beam?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.signTex.dispose();
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).getawayGarageSwap;
  }
}
