/**
 * S4214 - The Downtown Glass Sky Bridge. A 6-panel glass sky bridge sways
 * over the pavement west of street x = 0. The sway is the bridge: a panel
 * only clears cleanly while the whole bridge sways in one wave - tap the
 * panel offer during a unified crest and it clears; tap while the panels
 * are split and you lose 10 s. Six clean clears in 3 minutes pay PAY.gig
 * and clear 25 heat; a split finish still banks PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -12, CZ = -452;
const NEAR = 300;
const PANELS = 6;
const PANEL_D = 2.2;
const DECK_Y = 3.4;
const DURATION = 180;
const PHASE_LAG = 0.18; // radians of wave lag between neighbouring panels
const AMP = 0.14; // panel sway offset, metres
const UNIFIED_SPREAD = 0.05; // max panel offset spread that counts as one wave

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class DowntownGlassSkyBridge implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private bridge = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private staticMat = mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.45 });
  private lampMat = mats.unique({ color: 0x2a1c08, emissive: 0xffb400, emissiveIntensity: 1.4, roughness: 0.4 });
  private orbs: InstBatch | null = null;
  private startRing: InstHandle | null = null;
  private guide: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb400', size: 10 };
  private live = false;
  private timeLeft = 0;
  private cleared = 0;
  private clean = 0;
  private phase = 0;
  private swayAcc = 0;
  private unified = false;
  private lampState = ''; // last lamp colour applied
  private offsets = new Float32Array(PANELS);
  private lastOrbHex = new Int32Array(PANELS).fill(-1);
  private lastOrbY = new Float32Array(PANELS).fill(-999);
  private shown = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).downtownGlassSkyBridge = this;
    this.group.name = 'downtown-glass-sky-bridge';
    this.game.gfx.scene.add(this.group);
    this.bridge.name = 'sky-bridge-deck';
    this.group.add(this.bridge);
    this.buildBridge();
    this.buildGuide();
    this.spawnCar();
    this.orbs = inst.batch('orb', PANELS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.22, 0.22, 0.22) });
    this.startRing = inst.add('ring', { x: CX, y: 0.05, z: CZ + 9, scale: 2.2, color: 0xffb400, owner: this.group });
    props.add(this.group, 'neon', { x: CX, y: 4.4, z: CZ - 8.6, text: 'BRIDGE', color: 0xffb400, rotY: Math.PI / 2 });
    props.add(this.group, 'lamp', { x: CX - 3.5, z: CZ - 8 });
    props.add(this.group, 'floodlight', { x: CX + 3.2, z: CZ + 8.4, rotY: Math.PI });
    props.add(this.group, 'cones', { x: CX - 3, z: CZ + 8.4, color: 0xff7722, rotY: Math.PI / 2 });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'skybridge', name: 'SKY BRIDGE', glyph: 'B', bg: '#b8860b',
        rows: () => [
          { t: 'Downtown Glass Sky Bridge', s: this.live ? `Panel ${this.cleared + 1}/${PANELS} - ${Math.ceil(this.timeLeft)}s left` : 'Cross the wave, not the span', c: '#ffb400' },
          { t: this.live ? 'Tap a panel on the crest' : 'Start a crossing', s: this.live ? 'Split sway costs 10 s' : `${PAY.petty} dollars entry, ${PAY.gig} for 6 clean`, act: () => { if (!this.live) this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, cleared: this.cleared, clean: this.clean, unified: this.unified, timeLeft: this.live ? Math.ceil(this.timeLeft) : 0, phase: Math.round(this.phase * 100) / 100 };
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.timeLeft = DURATION;
    this.cleared = 0;
    this.clean = 0;
    this.swayAcc = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-glass-sky-bridge', text: 'Cross the wave - 6 panels' });
    this.game.hud.toast('SKY BRIDGE', `Clear ${PANELS} panels on the crest - ${PAY.gig} dollars for a clean crossing`);
    this.refreshOrbs();
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.setHud('');
    this.refreshOrbs();
  }

  private panelZ(i: number): number { return CZ - (PANELS - 1) * PANEL_D / 2 + i * PANEL_D; }

  private buildBridge() {
    const parts: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    const add = (list: THREE.BufferGeometry[], g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) => {
      g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
      const n = g.index ? g.toNonIndexed() : g;
      if (list === parts) tint(n, hex);
      list.push(n);
    };
    for (let i = 0; i < PANELS; i++) {
      const z = this.panelZ(i);
      add(parts, new THREE.BoxGeometry(3.2, 0.16, PANEL_D - 0.12), CX, DECK_Y, z, 0x9fd4ee);
      add(parts, new THREE.BoxGeometry(0.07, 0.9, PANEL_D - 0.12), CX - 1.6, DECK_Y + 0.5, z, 0x6fb8dd);
      add(parts, new THREE.BoxGeometry(0.07, 0.9, PANEL_D - 0.12), CX + 1.6, DECK_Y + 0.5, z, 0x6fb8dd);
      add(parts, new THREE.BoxGeometry(3.4, 0.14, 0.12), CX, DECK_Y - 0.16, z + PANEL_D / 2 - 0.06, 0x5a5e64);
      add(parts, new THREE.BoxGeometry(0.1, 0.1, PANEL_D), CX - 1.62, DECK_Y + 0.98, z, 0x5a5e64);
      add(parts, new THREE.BoxGeometry(0.1, 0.1, PANEL_D), CX + 1.62, DECK_Y + 0.98, z, 0x5a5e64);
      add(parts, new THREE.BoxGeometry(0.06, 0.06, PANEL_D), CX - 1.62, DECK_Y + 1.06, z, 0xffb400);
      add(parts, new THREE.BoxGeometry(0.06, 0.06, PANEL_D), CX + 1.62, DECK_Y + 1.06, z, 0xffb400);
    }
    for (const s of [-1, 1]) {
      const z = CZ + s * (PANELS * PANEL_D / 2 + 1.1);
      add(parts, new THREE.BoxGeometry(0.55, DECK_Y + 1.1, 0.55), CX - 1.4, (DECK_Y + 1.1) / 2, z, 0x5a5e64);
      add(parts, new THREE.BoxGeometry(0.55, DECK_Y + 1.1, 0.55), CX + 1.4, (DECK_Y + 1.1) / 2, z, 0x5a5e64);
      add(parts, new THREE.BoxGeometry(3.4, 0.35, 0.5), CX, DECK_Y + 1.05, z, 0x3a3d42);
      add(parts, new THREE.BoxGeometry(3.4, 0.3, 0.4), CX, DECK_Y - 0.15, z, 0x3a3d42);
      add(parts, new THREE.BoxGeometry(0.14, 0.14, 2.6), CX, DECK_Y + 0.35, z - s * 1.3, 0x3a3d42, 0.4 * s, 0, 0);
      add(parts, new THREE.BoxGeometry(4.2, 0.12, 1.1), CX, 0.06, z, 0x2e3136);
      add(glow, new THREE.BoxGeometry(3.4, 0.07, 0.12), CX, DECK_Y + 1.26, z, 0);
    }
    const lampZ = CZ - PANELS * PANEL_D / 2 - 1.1;
    add(parts, new THREE.CylinderGeometry(0.07, 0.1, 4.4, 8), CX - 2.2, 2.2, lampZ, 0x2e3136);
    add(glow, new THREE.SphereGeometry(0.32, 12, 10), CX - 2.2, 4.55, lampZ, 0);
    const geo = mergeGeometries(parts, false);
    const glowGeo = mergeGeometries(glow, false);
    parts.forEach((g) => g.dispose()); glow.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, this.staticMat);
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.userData.hero = true;
      this.bridge.add(mesh);
    }
    if (glowGeo) {
      this.geos.push(glowGeo);
      const mesh = new THREE.Mesh(glowGeo, this.lampMat);
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.userData.hero = true;
      this.bridge.add(mesh);
    }
    this.bridge.userData.noBatch = true;
  }

  private buildGuide() {
    const m = new CharacterModel(MODELS.woman);
    m.applyLook(randomLook('worker', true, () => 0.31));
    m.object.position.set(CX, 0, CZ + 9);
    m.object.rotation.y = Math.PI / 2;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.guide = m;
  }

  private spawnCar() {
    try {
      if (typeof this.game.spawnVehicle !== 'function') return;
      const kind = 'sedan';
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 4.2, 0.9, CZ - 6), Math.PI / 2, 0x2a6fd8);
      v.input.handbrake = true;
      this.car = v;
    } catch { /* car is decoration only */ }
  }

  private swaySpeed(): number {
    try { return (this.game as any).weather?.raining === true ? 1.9 : 1.45; } catch { return 1.45; }
  }

  private sampleSway() { // 10 Hz only while live: all panels in one wave, or split?
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < PANELS; i++) {
      const o = AMP * Math.sin(this.phase - i * PHASE_LAG);
      this.offsets[i] = o;
      if (o < lo) lo = o;
      if (o > hi) hi = o;
    }
    this.unified = hi - lo < UNIFIED_SPREAD;
    this.refreshOrbs();
    this.setLamp(this.unified ? 'crest' : 'split');
  }

  private refreshOrbs() {
    if (!this.orbs) return;
    for (let i = 0; i < PANELS; i++) {
      const hex = i < this.cleared ? 0x3cdc5a : this.live && i === this.cleared ? (this.unified ? 0x3cdc5a : 0xffb400) : 0x6688aa;
      if (hex === this.lastOrbHex[i]) continue;
      this.lastOrbHex[i] = hex;
      this.orbs.setColorAt(i, _c.setHex(hex));
    }
  }

  private syncOrbs() {
    if (!this.orbs) return;
    for (let i = 0; i < PANELS; i++) {
      const y = DECK_Y + 0.55 + this.offsets[i] + this.bridge.position.y;
      if (Math.abs(y - this.lastOrbY[i]) < 0.008) continue;
      this.lastOrbY[i] = y;
      _m.makeTranslation(CX - 1.75, y, this.panelZ(i));
      this.orbs.setMatrixAt(i, _m);
    }
  }

  private setShown(v: boolean) {
    if (v === this.shown) return;
    this.shown = v;
    this.group.visible = v;
  }

  private setLamp(state: string) {
    if (state === this.lampState) return;
    this.lampState = state;
    if (state === 'crest') this.lampMat.emissive.setHex(0x3cdc5a);
    else if (state === 'bad') this.lampMat.emissive.setHex(0xff4433);
    else this.lampMat.emissive.setHex(0xffb400);
  }

  private clearPanel() {
    if (!this.live || this.cleared >= PANELS) return;
    if (this.unified) {
      this.clean++;
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'downtown-glass-sky-bridge', text: `Panel ${this.cleared + 1} clean` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, this.panelZ(this.cleared)) });
      this.game.hud.toast(`PANEL ${this.cleared + 1} CLEAN`, 'On the crest');
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.setLamp('bad');
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'downtown-glass-sky-bridge', text: `Panel ${this.cleared + 1} split - 10 s` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, this.panelZ(this.cleared)) });
      this.game.hud.toast(`PANEL ${this.cleared + 1} SPLIT`, 'Split sway - 10 s lost');
    }
    this.cleared++;
    this.refreshOrbs();
    if (this.cleared >= PANELS) this.finish();
  }

  private finish() {
    const perfect = this.clean >= PANELS;
    this.live = false;
    if (perfect) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'sky bridge clean crossing' });
      try { this.game.wanted.addHeat(-25); } catch { /* heat optional */ }
      this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-glass-sky-bridge', text: `Clean crossing - +${PAY.gig} dollars, 25 heat cleared` });
      this.game.hud.toast('CROSSING BANKED', `+${PAY.gig} dollars - 25 heat cleared`);
    } else {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'sky bridge split crossing' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-glass-sky-bridge', text: `Split crossing - +${PAY.job} dollars` });
      this.game.hud.toast('CROSSING BANKED', `+${PAY.job} dollars - ${this.clean}/${PANELS} clean`);
    }
    this.setHud('');
    this.setLamp('split');
    this.refreshOrbs();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      const p = this.game.player.position;
      const ride = this.game.player.vehicle?.position ?? p;
      const keep = (p.x - CX) * (p.x - CX) + (p.z - CZ) * (p.z - CZ) < 60 * 60 || (ride.x - CX) * (ride.x - CX) + (ride.z - CZ) * (ride.z - CZ) < 60 * 60;
      this.setShown(keep);
      return;
    }
    this.setShown(true);
    const d = Math.min(dt, 0.05);
    this.phase += d * this.swaySpeed() * (this.live ? 1 : 0.45);
    const bob = this.live ? 1 : 0.45;
    const ny = 0.1 * bob * Math.sin(this.phase + 0.3);
    const nz = 0.02 * bob * Math.sin(this.phase);
    const nx = 0.014 * bob * Math.sin(this.phase * 0.7);
    if (Math.abs(ny - this.bridge.position.y) > 0.0004) this.bridge.position.y = ny;
    if (Math.abs(nz - this.bridge.rotation.z) > 0.0004) this.bridge.rotation.z = nz;
    if (Math.abs(nx - this.bridge.rotation.x) > 0.0004) this.bridge.rotation.x = nx;
    for (let i = 0; i < PANELS; i++) this.offsets[i] = AMP * Math.sin(this.phase - i * PHASE_LAG);
    this.syncOrbs();
    if (this.live) {
      this.timeLeft -= d;
      this.swayAcc += d;
      if (this.swayAcc >= 0.1) { this.swayAcc = 0; this.sampleSway(); }
      if (this.timeLeft <= 0) {
        this.live = false;
        this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-glass-sky-bridge', text: `${this.cleared}/${PANELS} panels` });
        this.game.hud.toast('TIME UP', `${this.cleared} of ${PANELS} panels crossed`);
        this.setHud('');
        this.refreshOrbs();
        this.setLamp('split');
      } else {
        this.setHud(`SKY BRIDGE ${this.cleared}/${PANELS} clean ${this.clean} - ${Math.ceil(this.timeLeft)}s - ${this.unified ? 'CREST - TAP NOW' : 'split sway'}`);
      }
    }
    if (this.guide && dx * dx + dz * dz < 120 * 120) this.guide.update(d);
    if (this.live) this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    if (!interact || this.game.dead) return;
    if (!this.live && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - (CZ + 9)) ** 2 < 36) {
      interact.offer({
        id: 'sky-bridge-start', x: CX, y: 1, z: CZ + 9, r: 4, priority: 3,
        label: `Cross the sky bridge - ${PAY.petty} dollars, ${PANELS} panels`,
        act: () => {
          if (!charge(this.game, PAY.petty, 'sky bridge')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
          this.start();
        },
      });
    } else if (this.live && this.cleared < PANELS) {
      const z = this.panelZ(this.cleared);
      if (!this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - z) ** 2 < 25) {
        interact.offer({
          id: `sky-bridge-panel-${this.cleared}`, x: CX, y: 1, z, r: 5, priority: 4,
          label: this.unified ? `Clear panel ${this.cleared + 1} - CREST` : `Clear panel ${this.cleared + 1} - wait for crest`,
          act: () => this.clearPanel(),
        });
      }
    }
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.startRing?.remove();
    this.startRing = null;
    this.orbs?.dispose();
    this.orbs = null;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.lampMat.dispose();
    delete (this.game as any).downtownGlassSkyBridge;
  }
}
