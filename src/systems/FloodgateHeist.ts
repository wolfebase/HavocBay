import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';

const CX = 540, CZ = -420; // open flat plot east of the street grid (x > 501), not the (246, -246) crossing
const START_X = CX + 12, START_Z = CZ + 12;
const NEAR = 300;
const RUN_SECS = 240;
const BAND_LO = 0.85, BAND_HI = 1.45, WATER_MAX = 2.2, WATER_MIN = 0.15;
const VIEW = 13, HALF = 0.55;
const _m = new THREE.Matrix4();
const _eye = new THREE.Vector3();
const _you = new THREE.Vector3();
const _col = new THREE.Color();

interface Safe { x: number; z: number; name: string; mesh: THREE.Mesh; mat: THREE.MeshStandardMaterial; ring: InstHandle; opened: boolean; }
interface Gate { x: number; z: number; name: string; rate: number; open: boolean; }
interface Guard { model: CharacterModel; x: number; z: number; yaw: number; wp: number; alert: number; seeT: number; spotCd: number; cone: THREE.Mesh; coneMat: THREE.MeshBasicMaterial; }

const SAFE_DEFS: Array<[number, number, string]> = [
  [CX - 9, CZ - 9, 'Northwest Safe'], [CX + 9, CZ - 9, 'Northeast Safe'],
  [CX - 9, CZ + 9, 'Southwest Safe'], [CX + 9, CZ + 9, 'Southeast Safe'],
];
const GATE_DEFS: Array<[number, number, string, number]> = [
  [CX - 6, CZ + 12, 'Main Drain', -0.45], [CX, CZ + 12, 'Inlet Gate', 0.38], [CX + 6, CZ + 12, 'Slow Drain', -0.17],
];
const WPS: Array<[number, number]> = [[CX - 12, CZ - 12], [CX + 12, CZ - 12], [CX + 12, CZ + 12], [CX - 12, CZ + 12]];

function flatTint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

export class FloodgateHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private readonly set = new THREE.Group();
  private safes: Safe[] = [];
  private gates: Gate[] = [];
  private guards: Guard[] = [];
  private gateBatch!: InstBatch;
  private water!: THREE.Mesh;
  private waterMat = mats.uniqueBasic({ color: 0x2aa8dd, transparent: true, opacity: 0.72, depthWrite: false });
  private gaugeMat = mats.unique({ color: 0x22262b, roughness: 0.5, metalness: 0.6, emissive: 0x22aa44, emissiveIntensity: 0.9 });
  private blip: Blip = { x: CX, z: CZ, color: '#35d8ff', size: 9 };
  private startRing!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private runT = 0;
  private level = 1.15;
  private outT = 0;
  private acc = 0;
  private completions = 0;
  private openedCount = 0;
  private lastWaterShown = -1;
  private lastWaterCol = '';
  private geoToDispose: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).floodgateHeist = this;
    this.group.name = 'floodgate-heist';
    this.set.name = 'floodgate-heist-set';
    this.group.add(this.set);
    this.game.gfx.scene.add(this.group);
    this.build();
    for (const [x, z, name, rate] of GATE_DEFS) this.gates.push({ x, z, name, rate, open: false });
    this.startRing = inst.add('ring', { x: START_X, y: 0.06, z: START_Z, scale: 3.2, color: 0x35d8ff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#aee8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    this.set.visible = false;
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 21 || h < 3; }
  private inBand(): boolean { return this.level >= BAND_LO && this.level <= BAND_HI; }
  private addHeat(h: number) {
    try { const w = (this.game as any).wanted ?? this.game.wanted; if (w && typeof w.addHeat === 'function') w.addHeat(h); } catch { /* toast-only */ }
  }
  private sound(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.55, position: new THREE.Vector3(x, 1.5, z) }); } catch { /* no audio */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private raining(): boolean {
    const w = (this.game as any).weather;
    if (!w) return false;
    if (w.name === 'rain' || w.name === 'storm') return true;
    return typeof w.cur?.rain === 'number' && w.cur.rain > 0.3;
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const floor = new THREE.BoxGeometry(26, 0.4, 26); flatTint(floor, 0x3a454d); floor.translate(CX, 0.2, CZ); parts.push(floor);
    const wallN = new THREE.BoxGeometry(26, 2.8, 0.7); flatTint(wallN, 0x4a565e); wallN.translate(CX, 1.4, CZ - 13); parts.push(wallN);
    const wallW = new THREE.BoxGeometry(0.7, 2.8, 26); flatTint(wallW, 0x4a565e); wallW.translate(CX - 13, 1.4, CZ); parts.push(wallW);
    const wallE = new THREE.BoxGeometry(0.7, 2.8, 26); flatTint(wallE, 0x4a565e); wallE.translate(CX + 13, 1.4, CZ); parts.push(wallE);
    const wallS = new THREE.BoxGeometry(26, 2.8, 0.7); flatTint(wallS, 0x55636c); wallS.translate(CX, 1.4, CZ + 13); parts.push(wallS);
    const roofN = new THREE.BoxGeometry(27, 0.2, 1.4); flatTint(roofN, 0xffb020); roofN.translate(CX, 2.9, CZ - 13); parts.push(roofN);
    const roofS = new THREE.BoxGeometry(27, 0.2, 1.4); flatTint(roofS, 0x35d8ff); roofS.translate(CX, 2.9, CZ + 13); parts.push(roofS);
    for (let i = 0; i < 4; i++) {
      const pole = new THREE.CylinderGeometry(0.09, 0.11, 3.4, 6); flatTint(pole, 0x22262b);
      pole.translate(CX - 11 + i * 7.3, 1.7, CZ + 12.2); parts.push(pole);
      const lamp = new THREE.SphereGeometry(0.18, 8, 6); flatTint(lamp, 0xffcf3f);
      lamp.translate(CX - 11 + i * 7.3, 3.5, CZ + 12.2); parts.push(lamp);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geoToDispose.push(geo);
      const kit = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 }));
      kit.castShadow = false; kit.receiveShadow = true; kit.matrixAutoUpdate = false; kit.updateMatrix();
      kit.name = 'floodgate-vault'; kit.userData.noBatch = true;
      this.set.add(kit);
    }
    const waterGeo = new THREE.PlaneGeometry(24.4, 24.4).rotateX(-Math.PI / 2);
    this.geoToDispose.push(waterGeo);
    this.water = new THREE.Mesh(waterGeo, this.waterMat);
    this.water.position.set(CX, this.level, CZ); this.water.castShadow = false; this.water.userData.noBatch = true; this.water.renderOrder = 2;
    this.set.add(this.water);
    const gaugeGeo = new THREE.BoxGeometry(0.5, 2.6, 0.5);
    this.geoToDispose.push(gaugeGeo);
    const gauge = new THREE.Mesh(gaugeGeo, this.gaugeMat);
    gauge.position.set(CX - 12.4, 1.3, CZ + 12.4); gauge.castShadow = false; gauge.userData.noBatch = true;
    this.set.add(gauge);
    const safeGeo = new THREE.BoxGeometry(1.2, 1.3, 0.8);
    this.geoToDispose.push(safeGeo);
    for (let i = 0; i < SAFE_DEFS.length; i++) {
      const [x, z, name] = SAFE_DEFS[i];
      const mat = mats.unique({ color: 0x2a4a6b, roughness: 0.35, metalness: 0.75, emissive: 0x2266aa, emissiveIntensity: 0.5 });
      const mesh = new THREE.Mesh(safeGeo, mat);
      mesh.position.set(x, 0.65, z); mesh.castShadow = false; mesh.userData.noBatch = true;
      this.set.add(mesh);
      const ring = inst.add('ring', { x, y: 0.06, z, scale: 2.4, color: 0x35d8ff, owner: this.set, visible: false });
      this.safes.push({ x, z, name, mesh, mat, ring, opened: false });
    }
    this.gateBatch = inst.batch('box', GATE_DEFS.length, { owner: this.set });
    this.refreshGates();
  }

  private refreshGates() {
    for (let i = 0; i < this.gates.length; i++) {
      const g = this.gates[i];
      _m.makeScale(1.6, g.open ? 0.7 : 2.4, 0.8);
      _m.setPosition(g.x, g.open ? 0.35 : 1.2, g.z);
      this.gateBatch.setMatrixAt(i, _m);
      this.gateBatch.setColorAt(i, _col.setHex(g.open ? (g.rate > 0 ? 0x35d8ff : 0xffb020) : 0x77808a));
    }
    this.gateBatch.instanceMatrix.needsUpdate = true;
    this.gateBatch.instanceColor.needsUpdate = true;
  }

  start() {
    if (this.active || this.disposed) return;
    this.set.visible = true;
    this.begin();
  }

  private begin() {
    if (this.active || this.disposed) return;
    this.active = true; this.runT = RUN_SECS; this.level = 1.95; this.outT = 0; this.acc = 0; this.openedCount = 0;
    for (const g of this.gates) g.open = false;
    this.refreshGates();
    for (const s of this.safes) { s.opened = false; s.mat.color.set(0x2a4a6b); s.mat.emissive.set(0x2266aa); s.mat.emissiveIntensity = 0.5; s.ring.setVisible(false); }
    this.spawnGuards();
    this.game.bus.emit('mission', { kind: 'start', id: 'floodgate-heist', text: 'Drain the vault into the green band, open 4 safes' });
    this.game.hud.toast('FLOODGATE HEIST LIVE', 'Open a drain, hold the water in the green band');
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', CX, CZ);
  }

  stop(ok: boolean) {
    if (!this.active) return;
    this.set.visible = false;
    this.active = false;
    this.dropGuards();
    for (const s of this.safes) s.ring.setVisible(false);
    this.level = 1.15;
    this.setHud('');
    if (ok) {
      this.completions++;
      this.game.bus.emit('mission', { kind: 'pass', id: 'floodgate-heist' });
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'floodgate heist' });
      this.game.hud.toast('HEIST COMPLETE', `All 4 safes drained: +${PAY.heist} dollars bonus`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'floodgate-heist' });
      this.game.hud.toast('HEIST FAILED', 'The vault pumps sealed the safes');
    }
  }

  private toggleGate(i: number) {
    if (!this.active) return;
    const g = this.gates[i];
    g.open = !g.open;
    this.refreshGates();
    this.game.hud.toast(`${g.name} ${g.open ? 'OPEN' : 'CLOSED'}`, g.open ? (g.rate > 0 ? 'Water flowing in' : 'Water draining') : 'Flow stopped');
    this.sound('/assets/audio/kenney-interface-sounds/click_002.ogg', g.x, g.z);
  }

  private openSafe(s: Safe) {
    if (!this.active || s.opened) return;
    if (!this.inBand()) { this.game.hud.toast('SAFE FLOATING SHUT', 'Water is outside the green band'); return; }
    s.opened = true;
    s.ring.setVisible(false);
    s.mat.color.set(0x2a6b3a); s.mat.emissive.set(0x22aa44); s.mat.emissiveIntensity = 0.8;
    const n = ++this.openedCount;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'floodgate safe' });
    this.game.hud.toast(`SAFE OPEN ${n}/4`, `+${PAY.job} dollars - keep the level in the band`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', s.x, s.z);
    if (n >= this.safes.length) this.stop(true);
  }

  private spawnGuards() {
    this.dropGuards();
    for (let i = 0; i < 3; i++) {
      const w = WPS[i];
      const model = new CharacterModel(MODELS.man);
      model.applyLook(randomLook('police', false, () => 0.37 + i * 0.17));
      model.object.position.set(w[0], 0, w[1]);
      model.whenReady.then(() => { if (!this.disposed && this.active) model.play('walk', 0); }).catch(() => {});
      this.set.add(model.object);
      const coneGeo = new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
      const coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.2, depthWrite: false });
      const cone = new THREE.Mesh(coneGeo, coneMat);
      cone.position.set(w[0], 0.08, w[1]); cone.castShadow = false; cone.userData.noBatch = true;
      this.set.add(cone);
      this.geoToDispose.push(coneGeo);
      this.guards.push({ model, x: w[0], z: w[1], yaw: 0, wp: (i + 1) % WPS.length, alert: 0, seeT: 0, spotCd: 0, cone, coneMat });
    }
  }

  private dropGuards() {
    for (const g of this.guards) {
      this.set.remove(g.model.object);
      this.set.remove(g.cone);
      g.coneMat.dispose();
    }
    this.guards.length = 0;
  }

  private stepGuard(g: Guard, dt: number) {
    const w = WPS[g.wp];
    if (w) {
      const dx = w[0] - g.x, dz = w[1] - g.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 1.4) {
        const speed = this.inBand() ? 2.6 : 3.6;
        const step = Math.min(dist, speed * dt);
        g.x += (dx / dist) * step; g.z += (dz / dist) * step;
        g.yaw = Math.atan2(dx, dz);
        g.model.locomote(speed);
      } else g.wp = (g.wp + 1) % WPS.length;
    }
    g.model.object.position.set(g.x, 0, g.z);
    g.model.object.rotation.y = g.yaw;
    g.model.update(dt);
    g.cone.position.set(g.x, 0.08, g.z);
    g.cone.rotation.y = g.yaw;
    g.seeT -= dt;
    const p = this.game.player.position;
    const dx = p.x - g.x, dz = p.z - g.z;
    const dist = Math.hypot(dx, dz);
    if (g.seeT <= 0 && dist < VIEW && dist > 0.5 && !this.game.player.vehicle) {
      g.seeT = 0.2;
      const off = Math.atan2(dx, dz) - g.yaw;
      const inCone = Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
      if (inCone && los(this.game, _eye.set(g.x, 1.6, g.z), _you.set(p.x, p.y + 0.6, p.z))) g.alert = Math.min(1, g.alert + 0.3);
      else g.alert = Math.max(0, g.alert - 0.3);
    } else g.alert = Math.max(0, g.alert - dt * 0.25);
    g.coneMat.color.setHex(g.alert > 0.6 ? 0xff4433 : g.alert > 0.05 ? 0xffc833 : 0x66ff99);
    if (g.spotCd > 0) g.spotCd -= dt;
    if (g.alert >= 1 && g.spotCd <= 0) {
      g.spotCd = 8; g.alert = 0.4;
      this.addHeat(50);
      this.game.hud.toast('GUARD SPOTTED YOU!', '+50 heat - break line of sight');
      this.sound('/assets/audio/kenney-impact-sounds/thud_002.ogg', g.x, g.z);
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, level: +this.level.toFixed(2), inBand: this.inBand(), opened: this.openedCount, timeLeft: Math.max(0, Math.round(this.runT)), guards: this.guards.length, gatesOpen: this.gates.filter((g) => g.open).length, completions: this.completions };
  }

  dispose() {
    this.disposed = true;
    this.set.visible = false;
    this.active = false;
    this.dropGuards();
    for (const s of this.safes) { s.ring.remove(); s.mat.dispose(); }
    this.startRing.remove();
    this.gateBatch.dispose();
    this.waterMat.dispose();
    this.gaugeMat.dispose();
    this.setHud('');
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geoToDispose) g.dispose();
    delete (this.game as any).floodgateHeist;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (!this.active) {
      const open = this.inHours();
      const atStart = (p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 36;
      this.startRing.setVisible(open && onFoot && atStart);
      for (const s of this.safes) s.ring.setVisible(false);
      if (open && onFoot && atStart && interact?.offer) {
        interact.offer({ id: 'floodgate-start', x: START_X, y: 1, z: START_Z, r: 4, priority: 5, label: `Start floodgate heist - 4 safes, finish +${PAY.heist} dollars`, act: () => this.start() });
      }
      this.setHud(atStart && !open ? 'Floodgate heist closed - back 21:00 to 03:00' : '');
      this.water.position.y = 1.15;
      this.waterMat.color.setHex(0x2aa8dd);
      this.gaugeMat.emissive.setHex(0x22aa44);
      return;
    }
    this.startRing.setVisible(false);
    this.runT -= d;
    if (this.runT <= 0) { this.runT = 0; this.stop(false); return; }
    let rate = 0.1 + (this.raining() ? 0.06 : 0);
    for (const g of this.gates) if (g.open) rate += g.rate;
    this.level = Math.max(WATER_MIN, Math.min(WATER_MAX, this.level + rate * d));
    const shown = Math.round(this.level * 100);
    if (shown !== this.lastWaterShown) {
      this.lastWaterShown = shown;
      this.water.position.y = this.level;
    }
    const col = this.inBand() ? '0x2ee08a' : this.level > BAND_HI ? '0x35d8ff' : '0xff5533';
    if (col !== this.lastWaterCol) {
      this.lastWaterCol = col;
      this.waterMat.color.setHex(parseInt(col.slice(2), 16));
      this.gaugeMat.emissive.setHex(this.inBand() ? 0x22aa44 : 0xff2211);
    }
    this.acc += d;
    if (this.acc >= 1) {
      this.acc -= 1;
      if (this.inBand()) this.outT = 0;
      else {
        this.outT++;
        if (this.outT >= 5) {
          this.outT = 0;
          this.addHeat(25);
          this.runT = Math.max(0, this.runT - 10);
          this.game.hud.toast('PUMPS WAKE THE GUARDS!', '+25 heat and -10 seconds - get back in the green band');
          this.sound('/assets/audio/kenney-impact-sounds/thud_001.ogg', CX, CZ);
          this.game.bus.emit('crime', { kind: 'floodgate-level', heat: 0, position: this.game.player.position.clone() });
        }
      }
    }
    const band = this.inBand();
    for (let i = 0; i < this.gates.length; i++) {
      const g = this.gates[i];
      if (onFoot && interact?.offer && (p.x - g.x) ** 2 + (p.z - g.z) ** 2 < 16) {
        interact.offer({ id: `floodgate-gate-${i}`, x: g.x, y: 1.2, z: g.z, r: 4, priority: 6, label: `${g.name} - ${g.open ? 'CLOSE' : 'OPEN'} (${g.rate > 0 ? 'fills' : 'drains'})`, act: () => this.toggleGate(i) });
      }
    }
    const next = this.safes.find((s) => !s.opened);
    if (next) {
      next.ring.setVisible(true);
      this.blip.x = next.x; this.blip.z = next.z;
      this.game.frameBlips.push(this.blip);
      if (onFoot && band && interact?.offer && (p.x - next.x) ** 2 + (p.z - next.z) ** 2 < 16) {
        interact.offer({ id: `floodgate-safe-${next.name}`, x: next.x, y: 1.2, z: next.z, r: 4, priority: 7, hold: 1.5, label: `Open ${next.name} - hold, +${PAY.job} dollars`, act: () => this.openSafe(next) });
      }
    }
    for (const g of this.guards) this.stepGuard(g, d);
    const mm = Math.floor(Math.max(0, this.runT) / 60), ss = Math.floor(Math.max(0, this.runT) % 60);
    const bars = Math.round(this.level / WATER_MAX * 12);
    const barTxt = '#'.repeat(Math.max(0, bars)) + '-'.repeat(Math.max(0, 12 - bars));
    this.setHud(`FLOODGATE ${this.openedCount}/4 - ${mm}:${ss < 10 ? '0' : ''}${ss} - WATER ${barTxt} ${this.level.toFixed(2)}m ${band ? 'GREEN BAND' : this.level > BAND_HI ? 'TOO HIGH - DRAIN!' : 'TOO LOW - REFILL!'}`);
  }
}
