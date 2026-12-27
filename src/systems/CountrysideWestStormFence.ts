import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = -540;
const CZ = -2010;
const GY = 80.9;
const NEAR = 300;
const PANELS = 6;
const PANEL_W = 2.2;
const FENCE_H = 2.6;
const GUST_S = 3.4;
const CALM_S = 4.6;
const STORM_S = 150;

const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class CountrysideWestStormFence implements System {
  static anchor = { x: CX, z: CZ, r: 50 };

  private group = new THREE.Group();
  private ring: InstHandle;
  private fence!: THREE.Mesh;
  private band!: THREE.Mesh;
  private fenceMat = mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35, side: THREE.DoubleSide });
  private gustMat = mats.unique({ color: 0xff9a2a, emissive: 0xff9a2a, emissiveIntensity: 0.35, transparent: true, opacity: 0.35, roughness: 0.4, side: THREE.DoubleSide });
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private blip = { x: CX, z: CZ, color: '#ff9a2a', size: 8 };
  private disposed = false;

  private storm = false;
  private timeLeft = 0;
  private braces = 0;
  private gusting = false;
  private phaseT = 0;
  private wxHeld: string | null = null;
  private ringX = CX;
  private ringZ = CZ;
  private ringColor = 0xffd23f;

  constructor(private game: Game) {
    (game as any).countrysideWestStormFence = this;
    this.group.name = 'countryside-west-storm-fence';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: GY + 0.08, z: CZ, scale: 2, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.makePed();
    this.makeCar();
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'stormfence', name: 'STORM FENCE', glyph: 'F', bg: '#b0621f',
        rows: () => [
          { t: 'Storm fence', s: this.storm ? `${this.braces}/${PANELS} braced - ${this.gusting ? 'GUST - brace now!' : 'calm'}` : 'Tap the fence offer to call a storm', c: '#ff9a2a' },
          { t: 'Gust brace', s: `${PAY.petty} dollars each, ${PAY.job} for 6`, act: () => { if (!this.storm) this.start(); } },
        ],
      });
    }
  }

  private build() {
    props.add(this.group, 'neon', { x: CX, y: GY + 4.4, z: CZ - 1.6, rotY: Math.PI, text: 'STORM', color: 0xff9a2a });
    props.add(this.group, 'lamp', { x: CX - 12, z: CZ - 4.5 });
    props.add(this.group, 'floodlight', { x: CX + 12, z: CZ - 4.5, rotY: Math.PI });
    props.add(this.group, 'cones', { x: CX + 9, z: CZ - 5, rotY: Math.PI / 2 });
    props.add(this.group, 'stall', { x: CX - 10, z: CZ + 5, rotY: Math.PI, text: 'GUST KIT', color: 0xb0621f });
    props.add(this.group, 'barrier', { x: CX + 14.5, z: CZ - 3.5, rotY: 0.3 });

    const parts: THREE.BufferGeometry[] = [];
    const put = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      g.translate(x, y, z);
      parts.push(tint(g, hex));
    };
    const pad = new THREE.BoxGeometry(18, 0.24, 7).toNonIndexed();
    pad.translate(CX, GY - 0.12, CZ);
    parts.push(tint(pad, 0x8a7650));
    for (let i = 0; i < 5; i++) {
      const g = new THREE.BoxGeometry(1.2, 0.3, 0.9).toNonIndexed();
      g.translate(CX - 7 + i * 3.5, GY + 0.15, CZ + 3.1);
      parts.push(tint(g, 0x6e5a3a));
    }
    for (let i = 0; i <= PANELS; i++) {
      const x = CX - PANELS * PANEL_W / 2 + i * PANEL_W;
      put(new THREE.BoxGeometry(0.16, FENCE_H + 0.35, 0.16).toNonIndexed(), x, GY + (FENCE_H + 0.35) / 2, CZ, 0x5a4630);
      put(new THREE.BoxGeometry(0.34, 0.3, 0.34).toNonIndexed(), x, GY + 0.15, CZ, 0x3d3226);
      const brace = new THREE.BoxGeometry(0.09, FENCE_H, 0.09).toNonIndexed();
      brace.rotateZ(i % 2 === 0 ? 0.62 : -0.62);
      brace.translate(x - PANEL_W / 2, GY + FENCE_H / 2, CZ);
      parts.push(tint(brace, 0x4a3a28));
    }
    put(new THREE.BoxGeometry(PANELS * PANEL_W + 0.3, 0.14, 0.12).toNonIndexed(), CX, GY + FENCE_H + 0.05, CZ, 0x6b563c);
    put(new THREE.BoxGeometry(PANELS * PANEL_W + 0.3, 0.12, 0.1).toNonIndexed(), CX, GY + FENCE_H * 0.55, CZ, 0x6b563c);
    put(new THREE.BoxGeometry(PANELS * PANEL_W + 0.3, 0.12, 0.1).toNonIndexed(), CX, GY + 0.35, CZ, 0x6b563c);
    put(new THREE.BoxGeometry(PANELS * PANEL_W + 0.3, 0.1, 0.1).toNonIndexed(), CX, GY + FENCE_H + 0.55, CZ - 0.9, 0xb23a2e);
    for (let i = 0; i < PANELS; i++) {
      const cx = CX - PANELS * PANEL_W / 2 + (i + 0.5) * PANEL_W;
      for (let s = 0; s < 4; s++) {
        const corrugated = i % 2 === 0 ? 0x7d8a94 : 0x8d9aa4;
        put(new THREE.BoxGeometry(0.42, FENCE_H - 0.5, 0.05).toNonIndexed(), cx - 0.75 + s * 0.5, GY + FENCE_H / 2, CZ, corrugated);
      }
      put(new THREE.BoxGeometry(PANEL_W - 0.15, 0.08, 0.08).toNonIndexed(), cx, GY + FENCE_H - 0.18, CZ + 0.07, 0xb23a2e);
      put(new THREE.BoxGeometry(PANEL_W - 0.15, 0.08, 0.08).toNonIndexed(), cx, GY + 0.52, CZ + 0.07, 0xb23a2e);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      this.fence = new THREE.Mesh(geo, this.fenceMat);
      this.fence.castShadow = false; this.fence.receiveShadow = true;
      this.group.add(this.fence);
    }
    const bandGeo = new THREE.BoxGeometry(2.4, FENCE_H + 0.8, 1.1);
    this.myGeos.push(bandGeo);
    this.band = new THREE.Mesh(bandGeo, this.gustMat);
    this.band.position.set(CX - 9, GY + (FENCE_H + 0.8) / 2, CZ);
    this.band.visible = false;
    this.group.add(this.band);
    const lampGeo = new THREE.SphereGeometry(0.28, 10, 8);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.gustMat);
    lamp.position.set(CX, GY + 3.3, CZ - 1.6);
    this.group.add(lamp);
  }

  private makePed() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.47));
      m.object.position.set(CX + 9.5, GY, CZ + 2.5);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { /* ped is dressing only */ }
  }

  private makeCar() {
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 16, GY + 0.9, CZ + 8), -Math.PI / 2, 0xb0621f);
      v.input.handbrake = true;
      this.car = v;
    } catch { /* car is dressing only */ }
  }

  start() {
    if (this.storm || this.disposed) return;
    this.storm = true;
    this.timeLeft = STORM_S;
    this.braces = 0;
    this.phaseT = 0;
    this.gusting = false;
    const w = (this.game as any).weather;
    this.wxHeld = typeof w?.name === 'string' ? w.name : null;
    w?.setWeather?.('storm', true);
    this.game.bus.emit('mission', { kind: 'start', id: 'storm-fence', text: 'Brace 6 panels on the gusts' });
    this.game.hud.toast('STORM AT THE FENCE', 'Brace a panel only while a gust sweeps');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, GY + 1, CZ) });
  }

  stop() {
    if (!this.storm) return;
    this.storm = false;
    this.gusting = false;
    this.braces = 0;
    this.phaseT = 0;
    if (this.band) this.band.visible = false;
    this.gustMat.emissiveIntensity = 0.35;
    this.gustMat.opacity = 0.35;
    this.ringX = CX; this.ringZ = CZ;
    this.ring.set(CX, GY + 0.08, CZ, 2);
    if (this.ringColor !== 0xffd23f) { this.ringColor = 0xffd23f; this.ring.setColor(0xffd23f); }
    this.ring.setVisible(true);
    const w = (this.game as any).weather;
    if (this.wxHeld && w?.setWeather) { try { w.setWeather(this.wxHeld, true); } catch { /* weather optional */ } }
    this.wxHeld = null;
    this.setHud('');
  }

  busy(): boolean { return this.storm; }

  private brace() {
    if (!this.storm) return;
    if (!this.gusting) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('CALM BRACE', '-10 seconds - wait for the gust band');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, GY + 1, CZ) });
      if (this.timeLeft <= 0) this.fail();
      return;
    }
    this.braces++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'storm fence brace on the gust' });
    this.game.hud.toast(`PANEL ${this.braces}/${PANELS} BRACED`, `+${PAY.petty} dollars - caught on the gust`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, GY + 1, CZ) });
    if (this.braces >= PANELS) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'storm fence banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'storm-fence' });
      this.game.hud.toast('FENCE BANKED', `+${PAY.job} dollars - all 6 held on the gusts`);
      this.stop();
    }
  }

  private fail() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'storm-fence' });
    this.game.hud.toast('STORM WON', 'The fence gave way - call another storm');
    this.stop();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private panelX(i: number): number {
    return CX - PANELS * PANEL_W / 2 + (i + 0.5) * PANEL_W;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    if (this.storm && this.ped && dx * dx + dz * dz < 120 * 120) this.ped.update(d);
    if (!this.storm) {
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'countryside-west-storm-fence-join', x: CX, y: GY + 1, z: CZ, r: 5, priority: 4, hold: 1,
          label: `Call the storm - 6 gust braces pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.fail(); return; }
    this.phaseT += d;
    const limit = this.gusting ? GUST_S : CALM_S;
    if (this.phaseT >= limit) {
      this.phaseT = 0;
      this.gusting = !this.gusting;
      if (this.gusting) {
        this.game.hud.toast('GUST SWEEPING THE FENCE', 'Brace a panel now');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, GY + 1, CZ) });
      }
    }
    if (this.gusting) {
      const frac = Math.min(1, this.phaseT / GUST_S);
      if (this.band) { this.band.visible = true; this.band.position.x = CX - 9 + frac * 18; }
      this.gustMat.emissiveIntensity = 1.6 + Math.sin(this.game.time * 14) * 0.5;
      this.gustMat.opacity = 0.85;
      if (this.fence) this.fence.rotation.z = Math.sin(this.game.time * 19) * 0.014;
    } else {
      if (this.band) this.band.visible = false;
      this.gustMat.emissiveIntensity = 0.35;
      this.gustMat.opacity = 0.35;
      if (this.fence) this.fence.rotation.z = 0;
    }
    const idx = Math.min(this.braces, PANELS - 1);
    const tx = this.panelX(idx), tz = CZ;
    if (tx !== this.ringX || tz !== this.ringZ) {
      this.ringX = tx; this.ringZ = tz;
      this.ring.set(tx, GY + 0.08, tz, 2);
    }
    const col = this.gusting ? 0xff4444 : 0xffd23f;
    if (col !== this.ringColor) { this.ringColor = col; this.ring.setColor(col); }
    this.ring.setVisible(true);
    this.setHud(`STORM FENCE ${this.braces}/${PANELS} - ${this.gusting ? 'GUST - brace now!' : 'calm, wait'} - ${Math.ceil(this.timeLeft)}s`);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - tx) ** 2 + (p.z - tz) ** 2 < 16) {
      (this.game as any).interact?.offer({
        id: 'countryside-west-storm-fence-brace', x: tx, y: GY + 1, z: tz, r: 4, priority: 6,
        hold: this.gusting ? 1 : 10,
        label: this.gusting ? `Brace panel ${this.braces + 1}/${PANELS} on the gust - +${PAY.petty} dollars` : `Brace panel ${this.braces + 1}/${PANELS} - calm costs 10 s`,
        act: () => this.brace(),
      });
    }
  }

  debug() {
    return { active: this.storm, visible: this.group.visible, gusting: this.gusting, braces: this.braces, timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    if (this.storm) {
      this.storm = false;
      const w = (this.game as any).weather;
      if (this.wxHeld && w?.setWeather) { try { w.setWeather(this.wxHeld, true); } catch { /* weather optional */ } }
      this.wxHeld = null;
    }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.gustMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).countrysideWestStormFence;
  }
}
