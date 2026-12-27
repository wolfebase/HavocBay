import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -150, CZ = 560, GY = -0.2;
const NEAR = 300;
const NEED = 6;
const SESSION = 150;
const START = { x: CX, z: 532 };
const CAR_KIND = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'hatchback';
const SPOT_Z: number[] = [];
for (let i = 0; i < NEED; i++) SPOT_Z.push(538 + i * 7);
function tinted(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class SunsetGoldenHourPier implements System {
  static anchor = { x: -164, z: 560, r: 60 };
  private group = new THREE.Group();
  private spotRings: InstHandle[] = [];
  private restRing: InstHandle | null = null;
  // exactly four materials: standing vertex-colour, glow, sign, spare (dark ground patches)
  private standMat = mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.25 });
  private goldMat = mats.unique({ color: 0x1a1206, emissive: 0xffb347, emissiveIntensity: 1.4, roughness: 0.4 });
  private signMat!: THREE.MeshBasicMaterial;
  private signTex: THREE.CanvasTexture | null = null;
  private shadowMat = mats.uniqueBasic({ color: 0x14242e, transparent: true, opacity: 0.55, depthWrite: false });
  private rail: InstHandle;
  private hand: InstHandle;
  private lastRailZ = Number.NaN;
  private railShown = false;
  private lastGlow = -1;
  private lastHandStep = -1;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private keeper: CharacterModel | null = null;
  private cars: Vehicle[] = [];
  private disposed = false;
  private live = false;
  private elapsed = 0;
  private greys = 0;
  private bankedPass: number[] = [-1, -1, -1, -1, -1, -1];
  private goldCount = 0;
  private washZ = SPOT_Z[0] - 7;
  private shadowPass = 0;
  private clearT = 0;
  private blip = { x: CX, z: CZ, color: '#ffb347', size: 8 };

  constructor(private game: Game) {
    (game as any).sunsetGoldenHourPier = this;
    this.group.name = 'sunset-golden-hour-pier';
    this.game.gfx.scene.add(this.group);
    this.restRing = inst.add('ring', { x: START.x, y: GY + 0.06, z: START.z, scale: 2.5, color: 0x35e0ff, owner: this.group });
    for (let i = 0; i < NEED; i++) {
      const h = inst.add('ring', { x: CX, y: GY + 0.06, z: SPOT_Z[i], scale: 2, color: 0x35e0ff, owner: this.group });
      h.setVisible(false);
      this.spotRings.push(h);
    }
    this.makeSign();
    this.build();
    this.rail = inst.add('box', { x: CX, y: GY + 0.36, z: this.washZ, sx: 3.6, sy: 0.08, sz: 1.3, color: 0x14242e, owner: this.group });
    this.rail.setVisible(false);
    this.hand = inst.add('box', { x: CX, y: GY + 0.5, z: 535.2, sx: 0.9, sy: 0.06, sz: 0.32, color: 0xffd23f, owner: this.group });
    this.hand.setVisible(true);
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('beach', false, () => 0.61));
      m.object.position.set(CX + 1.5, GY, START.z - 1);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.keeper = m;
    } catch { this.keeper = null; }
    try {
      const v = this.game.spawnVehicle(CAR_KIND, new THREE.Vector3(-157.5, 0.9, 543), 0, 0x35e0ff);
      v.input.handbrake = true;
      this.cars.push(v);
    } catch { /* kerb car is dressing only */ }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private makeSign() {
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 128;
    const c = cv.getContext('2d');
    if (c) {
      c.fillStyle = '#241204'; c.fillRect(0, 0, 512, 128);
      c.strokeStyle = '#ffb347'; c.lineWidth = 6; c.strokeRect(8, 8, 496, 112);
      c.fillStyle = '#ffd98a'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.font = '700 62px Rajdhani, sans-serif'; c.fillText('GOLDEN', 256, 52);
      c.fillStyle = '#ff8a5c'; c.font = '700 26px Rajdhani, sans-serif'; c.fillText('SUNSET PIER', 256, 100);
    }
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    this.signTex = tex;
    this.signMat = mats.uniqueBasic({ map: tex });
  }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    const sign: THREE.BufferGeometry[] = [];
    const shade: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => {
      const g = tinted(geo, hex);
      g.translate(x, y, z);
      parts.push(g);
    };
    const plain = (dst: THREE.BufferGeometry[], geo: THREE.BufferGeometry, x: number, y: number, z: number, rotY = 0) => {
      if (rotY) geo.rotateY(rotY);
      geo.translate(x, y, z);
      dst.push(geo);
    };
    add(new THREE.BoxGeometry(4, 0.3, 42), 0x8a5f38, CX, GY + 0.15, CZ);
    add(new THREE.BoxGeometry(4.4, 0.12, 42), 0x35e0ff, CX, GY + 0.31, CZ);
    add(new THREE.BoxGeometry(4.6, 0.7, 1.2), 0xff8a5c, CX, GY + 0.45, 533.5);
    add(new THREE.BoxGeometry(4.6, 0.25, 0.3), 0x35e0ff, CX, GY + 0.85, 533.5);
    add(new THREE.CylinderGeometry(1.25, 1.25, 0.12, 20), 0x2f4a5a, CX, GY + 0.38, 535.2);
    add(new THREE.CylinderGeometry(1.05, 1.05, 0.14, 20), 0xffd98a, CX, GY + 0.4, 535.2);
    for (let k = 0; k < 8; k++) {
      const a = k * Math.PI / 4;
      add(new THREE.BoxGeometry(0.09, 0.06, 0.32), 0xff8a5c, CX + Math.sin(a) * 0.9, GY + 0.48, 535.2 + Math.cos(a) * 0.9);
    }
    // dial hand is the moving SharedInst 'box' (see update), not a standing part
    for (let i = 0; i < 8; i++) {
      const z = 537 + i * 5.5;
      add(new THREE.BoxGeometry(0.4, 1.1, 0.4), 0x6b4a2e, CX - 1.8, GY - 0.4, z);
      add(new THREE.BoxGeometry(0.4, 1.1, 0.4), 0x6b4a2e, CX + 1.8, GY - 0.4, z);
    }
    for (let i = 0; i < NEED; i++) {
      add(new THREE.BoxGeometry(0.18, 3.1, 0.18), 0x2f4a5a, CX, GY + 1.85, SPOT_Z[i]);
      plain(glow, new THREE.BoxGeometry(0.5, 0.35, 0.5), CX, GY + 3.15, SPOT_Z[i]);
      plain(glow, new THREE.BoxGeometry(0.7, 0.12, 0.7), CX, GY + 3.4, SPOT_Z[i]);
    }
    for (let i = 0; i < 9; i++) {
      const z = 535.5 + i * 5;
      add(new THREE.BoxGeometry(0.12, 0.9, 0.12), 0x2b3a4a, CX - 2, GY + 0.75, z);
      add(new THREE.BoxGeometry(0.12, 0.9, 0.12), 0x2b3a4a, CX + 2, GY + 0.75, z);
      add(new THREE.BoxGeometry(4.1, 0.1, 0.12), 0x2b3a4a, CX, GY + 1.15, z);
      add(new THREE.BoxGeometry(4.1, 0.1, 0.12), 0xff8a5c, CX, GY + 0.65, z);
    }
    for (let i = 0; i < 5; i++) {
      const z = 540 + i * 8.5;
      add(new THREE.BoxGeometry(0.1, 0.9, 0.1), 0xff8a5c, CX + 2.1, GY + 0.65, z);
      add(new THREE.BoxGeometry(0.1, 0.9, 0.1), 0xff8a5c, CX + 2.1, GY + 0.65, z + 4);
      add(new THREE.BoxGeometry(0.12, 0.1, 4.2), 0x35e0ff, CX + 2.1, GY + 1.1, z + 2);
    }
    // front lamp + lamp heads, all into the one glow mesh
    plain(glow, new THREE.BoxGeometry(0.7, 0.35, 0.7), CX, GY + 3.4, 533.5);
    for (const sx of [-3, 3]) {
      add(new THREE.BoxGeometry(0.14, 3.4, 0.14), 0x2f4a5a, CX + sx, GY + 1.7, START.z - 1);
      add(new THREE.BoxGeometry(0.9, 0.1, 0.1), 0x2f4a5a, CX + sx, GY + 3.35, START.z - 1);
      plain(glow, new THREE.BoxGeometry(0.5, 0.25, 0.3), CX + sx, GY + 3.5, START.z - 1);
    }
    // crates, barrier and cones that used to be separate PropKit props
    add(new THREE.BoxGeometry(0.9, 0.9, 0.9), 0x8a5f38, CX + 3.5, GY + 0.45, 576);
    add(new THREE.BoxGeometry(0.8, 0.8, 0.8), 0x6b4a2e, CX + 3.5, GY + 1.3, 576);
    add(new THREE.BoxGeometry(0.8, 0.8, 0.8), 0xff8a5c, CX + 4.2, GY + 0.4, 576.6);
    add(new THREE.BoxGeometry(0.12, 0.9, 0.12), 0x2b3a4a, CX - 3.4, GY + 0.45, 576);
    add(new THREE.BoxGeometry(0.12, 0.9, 0.12), 0x2b3a4a, CX - 2.6, GY + 0.45, 576);
    add(new THREE.BoxGeometry(1.1, 0.18, 0.18), 0xff8a3d, CX - 3, GY + 0.9, 576);
    for (let i = 0; i < 4; i++) add(new THREE.ConeGeometry(0.28, 0.7, 10), 0xff8a3d, CX + 3.5, GY + 0.35, 573 + i * 1.1);
    // sign posts (standing) and the GOLDEN board (sign mesh)
    add(new THREE.BoxGeometry(0.16, 3.8, 0.16), 0x6b4a2e, CX - 1.4, GY + 1.9, START.z - 3);
    add(new THREE.BoxGeometry(0.16, 3.8, 0.16), 0x6b4a2e, CX + 1.4, GY + 1.9, START.z - 3);
    plain(sign, new THREE.BoxGeometry(3.4, 1.0, 0.18), CX, GY + 4.2, START.z - 3);
    // spare material: flat dark patches under the dial, sign and crates
    plain(shade, new THREE.BoxGeometry(3, 0.02, 3), CX, GY + 0.02, 535.2);
    plain(shade, new THREE.BoxGeometry(3.4, 0.02, 0.8), CX, GY + 0.02, START.z - 3);
    plain(shade, new THREE.BoxGeometry(2.2, 0.02, 2.2), CX + 3.5, GY + 0.02, 576);
    this.merged(parts, this.standMat);
    this.merged(glow, this.goldMat);
    this.merged(sign, this.signMat);
    this.merged(shade, this.shadowMat);
  }

  busy() { return this.live; }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'golden hour pier shadow bank')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to bank the shadow`);
      return;
    }
    this.live = true;
    this.elapsed = 0;
    this.greys = 0;
    this.goldCount = 0;
    this.bankedPass = [-1, -1, -1, -1, -1, -1];
    this.washZ = SPOT_Z[0] - 7;
    this.shadowPass = 0;
    this.clearT = 0;
    this.lastRailZ = Number.NaN;
    this.setRail(true);
    this.restRing?.setVisible(false);
    for (let i = 0; i < NEED; i++) {
      this.spotRings[i]?.setVisible(true);
      this.spotRings[i]?.setColor(0x35e0ff);
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-golden-hour-pier', text: 'Bank 6 times while the shadow crosses the pier' });
    this.game.hud.toast('SHADOW BANK OPEN', 'Bank only while the shadow rail crosses your ring');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.end(false, true); }

  private setRail(v: boolean) {
    if (this.railShown === v) return;
    this.railShown = v;
    this.rail.setVisible(v);
  }
  private setGlow(v: number) {
    const q = Math.round(v * 20) / 20;
    if (q === this.lastGlow) return;
    this.lastGlow = q;
    this.goldMat.emissiveIntensity = q;
  }
  private stepHand() {
    const step = Math.round((this.game.time * 0.15) / 0.03);
    if (step === this.lastHandStep) return;
    this.lastHandStep = step;
    const a = step * 0.03;
    this.hand.setTRS(CX + Math.sin(a) * 0.45, GY + 0.5, 535.2 + Math.cos(a) * 0.45, 0.9, 0.06, 0.32, a - Math.PI / 2);
  }

  private timeLeft() { return Math.max(0, SESSION - this.elapsed - this.greys * 10); }

  private isGoldHour() { const h = this.game.gfx.timeOfDay; return h >= 16.5 && h < 19.5; }

  private shadowWindow() { return this.isGoldHour() ? 3.6 : 3.0; }

  private crossing(i: number) { return Math.abs(this.washZ - SPOT_Z[i]) <= this.shadowWindow(); }

  private end(won: boolean, calledOff = false) {
    if (!this.live) return;
    this.live = false;
    this.setRail(false);
    this.restRing?.setVisible(true);
    for (const h of this.spotRings) h.setVisible(false);
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'golden hour pier shadow bank' });
      this.game.hud.toast('PIER BANKED', `+${PAY.job} dollars - 6 shadow banks`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-golden-hour-pier' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    } else if (calledOff) {
      this.game.hud.toast('SHADOW BANK CALLED OFF', 'The shadow moves on');
      this.game.bus.emit('mission', { kind: 'abandon', id: 'sunset-golden-hour-pier' });
    } else {
      this.game.hud.toast('SHADOW GONE', `${this.goldCount}/${NEED} shadow banks - no payout`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-golden-hour-pier' });
    }
  }

  private bankAt(i: number) {
    if (!this.live || this.bankedPass[i] === this.shadowPass) return;
    if (this.crossing(i)) {
      this.bankedPass[i] = this.shadowPass;
      this.goldCount++;
      this.spotRings[i]?.setColor(0xffd23f);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, SPOT_Z[i]) });
      if (this.goldCount >= NEED) { this.end(true); return; }
      this.game.hud.toast(`SHADOW BANK ${this.goldCount}/${NEED}`, 'Banked while the shadow crossed');
    } else {
      this.greys++;
      this.spotRings[i]?.setColor(0x888888);
      this.game.hud.toast('NO SHADOW', 'No shadow on your ring - 10 seconds lost');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, SPOT_Z[i]) });
      if (this.timeLeft() <= 0) this.end(false);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) {
      // over 300 m from the pier centre (every part is within 32 m of it): hide only if the ride is also clear
      const ride = this.game.player.vehicle ?? (this.game as any).flying;
      const rp = ride?.position ?? ride?.model?.group?.position;
      if (!(rp && (rp.x - CX) ** 2 + (rp.z - CZ) ** 2 < 60 * 60) && this.group.visible) this.group.visible = false;
      return;
    }
    if (!this.group.visible) this.group.visible = true;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.stepHand();
    if (this.keeper && dx * dx + dz * dz < 120 * 120) this.keeper.update(dt);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const atStart = !this.game.player.vehicle && !this.game.dead && (p.x - START.x) ** 2 + (p.z - START.z) ** 2 < 36;
    if (!this.live) {
      this.setGlow(0.7 + Math.sin(this.game.time * 2) * 0.2);
      this.setHud(atStart ? 'GOLDEN HOUR PIER - bank the shadow' : '');
      if (atStart) {
        (this.game as any).interact?.offer({
          id: 'sunset-golden-hour-pier-start', x: START.x, y: GY + 1, z: START.z, r: 5, priority: 5,
          label: `Shadow Bank - ${PAY.petty} dollars, 6 banks pay ${PAY.job}`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.elapsed += dt;
    if (this.timeLeft() <= 0) { this.end(false); return; }
    if (this.clearT > 0) {
      this.clearT -= dt;
      this.setRail(false);
      if (this.clearT <= 0) { this.washZ = SPOT_Z[0] - 7; this.shadowPass++; this.lastRailZ = Number.NaN; this.setRail(true); }
    } else {
      this.washZ += dt * (this.isGoldHour() ? 1.7 : 1.3);
      if (Math.abs(this.washZ - this.lastRailZ) > 0.01) {
        this.lastRailZ = this.washZ;
        this.rail.setTRS(CX, GY + 0.36, this.washZ, 3.6, 0.08, 1.3);
      }
      if (this.washZ > SPOT_Z[NEED - 1] + 7) this.clearT = 1.2;
    }
    this.setGlow(1.5 + Math.sin(this.game.time * 5) * 0.5);
    if (!this.game.player.vehicle && !this.game.dead) {
      for (let i = 0; i < NEED; i++) {
        if (this.bankedPass[i] === this.shadowPass) continue;
        const px = p.x - CX, pz = p.z - SPOT_Z[i];
        if (px * px + pz * pz < 12.25) {
          (this.game as any).interact?.offer({
            id: `sunset-golden-hour-pier-bank-${i}`, x: CX, y: GY + 1, z: SPOT_Z[i], r: 3.5, priority: 8,
            label: this.crossing(i) ? `Bank the shadow ${this.goldCount + 1}/${NEED}` : 'Bank - no shadow, costs 10 seconds',
            act: () => this.bankAt(i),
          });
        }
      }
      if (atStart) {
        (this.game as any).interact?.offer({
          id: 'sunset-golden-hour-pier-stop', x: START.x, y: GY + 1, z: START.z, r: 5, priority: 3,
          label: 'Call the Shadow Bank off', act: () => this.stop(),
        });
      }
    }
    this.setHud(`SHADOW BANK ${this.goldCount}/${NEED} - ${Math.ceil(this.timeLeft())}s${this.isGoldHour() ? ' - golden hour' : ''}`);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, gold: this.goldCount, greys: this.greys, tLeft: this.live ? Math.ceil(this.timeLeft()) : 0, washZ: Math.round(this.washZ * 10) / 10 };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
    this.cars.length = 0;
    this.restRing?.remove();
    this.restRing = null;
    for (const h of this.spotRings) h.remove();
    this.spotRings.length = 0;
    this.rail?.remove();
    this.hand?.remove();
    this.goldMat.dispose();
    this.signMat?.dispose();
    this.signTex?.dispose();
    this.shadowMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).sunsetGoldenHourPier;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }
}
