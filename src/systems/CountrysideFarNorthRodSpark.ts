/**
 * S4325 - Countryside Far North Rod Spark, the cone rebuild: the cone is the password.
 * A rod only sparks while the lightning cone is on it, so you hunt the beam and
 * stay out of the dark. Start for PAY.petty (150 s), then tap a rod only while
 * the cone covers it: 6 sparks pay PAY.job, a dark-rod ground costs 10 s.
 * One timber front (gold ROD sign) with 4 rods merged into one mesh, one parked
 * real car, six PropKit props, one ground ring (<= 3 m) and one unique emissive
 * material shared by the lightning cone and the front lamp. (969, -1487, ground y ~66.9.)
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 969, CZ = -1487;
const NEAR = 300, TOTAL_S = 150, NEED = 6;
const GOLD = 0xffc933, RUST = 0xc25a24, TIMBER = 0x6e4f30, DARK = 0x4a3520, STONE = 0x6f6a60, COPPER = 0xb87333;
const ROD_DX = [-6, -2, 2, 6];
const ROD_Z = CZ + 1.5;
const ROD_H = 6.5;
const HIT_R = 1.8; // metres from the cone axis counts as "in the cone"
const FRONT_Z = CZ - 5.5;
const _tipColor = new THREE.Color();

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class CountrysideFarNorthRodSpark implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private tips: ReturnType<typeof inst.batch> | null = null;
  private cone: THREE.Mesh | null = null;
  private glowMat: THREE.MeshStandardMaterial | null = null;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffc933', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private gy = 66.9;
  private rodY: number[] = [66.9, 66.9, 66.9, 66.9];
  private left = TOTAL_S;
  private sparks = 0;
  private wins = 0;
  private t = 0;
  private coneX = CX;
  private coneZ = ROD_Z;
  private hitRod = -2; // -1 = cone over no rod, -2 = not yet drawn
  private groundCd = 0;
  private prevWeather: string | null = null;
  private prevAuto = true;

  constructor(private game: Game) {
    (game as any).countrysideFarNorthRodSpark = this;
    this.group.name = 'countryside-far-north-rod-spark';
    game.gfx.scene.add(this.group);
    try { this.gy = game.city?.heightAt(CX, CZ) ?? 66.9; } catch { this.gy = 66.9; }
    if (!Number.isFinite(this.gy)) this.gy = 66.9;
    for (let i = 0; i < ROD_DX.length; i++) {
      try { const y = game.city?.heightAt(CX + ROD_DX[i], ROD_Z) ?? this.gy; if (Number.isFinite(y)) this.rodY[i] = y; } catch { /* keep base y */ }
    }
    this.buildFront();
    this.buildCone();
    this.buildDressing();
    this.spawnCar();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-hunt'); });
  }

  busy(): boolean { return this.active; }
  stop() { if (this.active) this.end(false, 'Hunt called off'); }

  debug() {
    return { active: this.active, visible: this.group.visible, sparks: this.sparks, wins: this.wins, hitRod: this.hitRod, timeLeft: Math.max(0, Math.ceil(this.left)), car: !!this.car };
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => {
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    // Timber front, facing -z toward the show spot: panel, posts, gold trim, foot stones.
    put(new THREE.BoxGeometry(4.2, 1.8, 0.18), RUST, CX, this.gy + 2.2, FRONT_Z);
    put(new THREE.BoxGeometry(4.35, 0.18, 0.2), GOLD, CX, this.gy + 3.18, FRONT_Z);
    put(new THREE.BoxGeometry(4.35, 0.18, 0.2), GOLD, CX, this.gy + 1.22, FRONT_Z);
    for (const s of [-1, 1]) {
      put(new THREE.BoxGeometry(0.24, 3.4, 0.24), TIMBER, CX + s * 2.05, this.gy + 1.7, FRONT_Z, );
      put(new THREE.BoxGeometry(0.8, 0.32, 0.8), STONE, CX + s * 2.05, this.gy + 0.16, FRONT_Z);
    }
    put(new THREE.BoxGeometry(0.5, 0.45, 0.5), DARK, CX, this.gy + 0.22, FRONT_Z + 0.4);
    // Four rods: twin leaning legs, crossbars, copper rod and tip ball each.
    for (let r = 0; r < ROD_DX.length; r++) {
      const x = CX + ROD_DX[r], y0 = this.rodY[r];
      for (const s of [-1, 1]) {
        const leg = new THREE.BoxGeometry(0.3, ROD_H - 0.6, 0.3).toNonIndexed();
        leg.rotateZ(s * 0.07);
        leg.translate(x + s * 0.5, y0 + (ROD_H - 0.6) / 2, ROD_Z);
        parts.push(coloured(leg, TIMBER));
      }
      for (const y of [1.6, 3.2, 4.8]) {
        const bar = new THREE.BoxGeometry(1.3, 0.15, 0.13).toNonIndexed();
        bar.rotateZ(y % 3.2 === 1.6 ? 0.5 : -0.5);
        bar.translate(x, y0 + y, ROD_Z);
        parts.push(coloured(bar, GOLD));
      }
      put(new THREE.BoxGeometry(0.5, 0.4, 0.5), DARK, x, y0 + 0.2, ROD_Z);
      put(new THREE.BoxGeometry(1.0, 0.3, 1.0), STONE, x, y0 + 0.15, ROD_Z - 0.55);
      put(new THREE.CylinderGeometry(0.09, 0.11, 1.5, 8), COPPER, x, y0 + ROD_H - 0.6, ROD_Z);
      put(new THREE.SphereGeometry(0.28, 12, 9), GOLD, x, y0 + ROD_H + 0.1, ROD_Z);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix(); mesh.userData.hero = true;
    this.group.add(mesh);
    // Rod tip orbs (SharedInst batch): lit gold when the cone is over that rod.
    const m = new THREE.Matrix4();
    this.tips = inst.batch('orb', ROD_DX.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.4, 0.4, 0.4) });
    for (let r = 0; r < ROD_DX.length; r++) {
      m.makeTranslation(CX + ROD_DX[r], this.rodY[r] + ROD_H + 0.1, ROD_Z);
      this.tips.setMatrixAt(r, m);
      this.tips.setColorAt(r, _tipColor.setHex(0x6b6f66));
    }
  }

  private buildCone() {
    this.glowMat = mats.unique({ color: 0x332200, emissive: GOLD, emissiveIntensity: 0.15, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide });
    const coneGeo = new THREE.CylinderGeometry(0.35, 2.3, 30, 20, 1, true);
    this.myGeos.push(coneGeo);
    this.cone = new THREE.Mesh(coneGeo, this.glowMat);
    this.cone.position.set(CX, this.gy + 19, ROD_Z);
    this.cone.castShadow = false;
    this.cone.visible = false;
    this.cone.frustumCulled = false;
    this.group.add(this.cone);
    const lampGeo = new THREE.BoxGeometry(0.7, 0.4, 0.45);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.glowMat);
    lamp.position.set(CX + 1.15, this.gy + 3.55, FRONT_Z - 0.35);
    lamp.castShadow = false;
    this.group.add(lamp);
  }

  private buildDressing() {
    props.add(this.group, 'neon', { x: CX, y: this.gy + 4.4, z: FRONT_Z - 0.9, rotY: Math.PI, text: 'ROD', color: GOLD });
    props.add(this.group, 'lamp', { x: CX - 9, z: CZ + 6 });
    props.add(this.group, 'floodlight', { x: CX + 9, z: CZ - 2, rotY: -0.6 });
    props.add(this.group, 'cones', { x: CX + 5, z: CZ + 7, rotY: Math.PI / 2, color: GOLD });
    props.add(this.group, 'stall', { x: CX - 8, z: CZ + 6.5, rotY: 0.15, text: 'ROD', color: RUST });
    props.add(this.group, 'barrier', { x: CX - 2, z: CZ + 9, rotY: 0.05 });
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 2.6, color: GOLD, owner: this.group });
  }

  private spawnCar() {
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 12.5, this.gy + 0.9, CZ - 3), -0.5, 0xb8571f);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private start() {
    if (this.active || this.disposed || this.game.dead || this.game.player?.vehicle) return;
    if (!charge(this.game, PAY.petty, 'rod spark hunt')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to hunt`); return; }
    this.active = true; this.left = TOTAL_S; this.sparks = 0; this.groundCd = 0; this.hitRod = -2;
    const wx = (this.game as any).weather;
    if (wx && typeof wx.setWeather === 'function') {
      try { this.prevWeather = typeof wx.name === 'string' ? wx.name : null; this.prevAuto = wx.auto !== false; wx.auto = false; wx.setWeather('storm', true); } catch { this.prevWeather = null; }
    }
    if (this.cone) this.cone.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'rod-spark', text: 'Ground a rod only while the lightning cone is on it - 6 sparks' });
    this.game.hud.toast('THE CONE IS THE PASSWORD', `Ground rods in the beam - 6 sparks pay ${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, this.gy + ROD_H, CZ) });
  }

  private ground(rod: number) {
    if (!this.active || this.disposed || this.groundCd > 0) return;
    this.groundCd = 1.0;
    if (rod === this.hitRod) {
      this.sparks++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX + ROD_DX[rod], this.rodY[rod] + 1, ROD_Z) });
      if (this.sparks >= NEED) { this.end(true, `6 sparks caught with ${Math.ceil(this.left)} s to spare`); return; }
      this.game.hud.toast(`SPARK ${this.sparks}/${NEED}`, 'Grounded in the cone - hunt the beam');
    } else {
      this.left = Math.max(0, this.left - 10);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX + ROD_DX[rod], this.rodY[rod] + 1, ROD_Z) });
      this.game.hud.toast('DARK ROD!', 'No cone on that rod - that ground cost you 10 s');
      if (this.left <= 0) this.end(false, 'Out of time - the cone kept moving');
    }
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (this.cone) this.cone.visible = false;
    if (this.glowMat) this.glowMat.emissiveIntensity = 0.15;
    this.hitRod = -2;
    if (this.tips) for (let r = 0; r < ROD_DX.length; r++) this.tips.setColorAt(r, _tipColor.setHex(0x6b6f66));
    const wx = (this.game as any).weather;
    if (this.prevWeather && wx && typeof wx.setWeather === 'function') {
      try { wx.auto = this.prevAuto; wx.setWeather(this.prevWeather, false); } catch { /* weather optional */ }
    }
    this.prevWeather = null;
    this.setHud('');
    if (won) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'rod cone spark hunt banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'rod-spark', text: 'Six sparks grounded inside the cone' });
      this.game.hud.toast('ROD BANKED!', `${why} - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'rod-spark', text: why });
      this.game.hud.toast('HUNT OVER', why);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.t += d;

    if (!this.active) {
      if (this.glowMat) this.glowMat.emissiveIntensity = 0.15;
      if (!this.game.dead && !this.game.player?.vehicle && this.game.player) {
        const p = this.game.player.position;
        if (Math.hypot(p.x - CX, p.z - CZ) < 7) {
          (this.game as any).interact?.offer({
            id: 'rod-spark-start', x: CX, y: this.gy + 1, z: CZ, r: 7, priority: 4,
            label: `Hunt the lightning cone - ${PAY.petty} dollars, 6 sparks pay ${PAY.job}`,
            act: () => this.start(),
          });
          this.setHud(`ROD - ground a rod only while the cone is on it; ${PAY.petty} dollars to start`);
          return;
        }
      }
      this.setHud('');
      return;
    }

    this.left -= d;
    if (this.left <= 0) { this.end(false, 'Out of time - the cone kept moving'); return; }
    if (this.game.dead) { this.end(false, 'You went down mid-hunt'); return; }
    const p = this.game.player.position;
    if (this.game.player.vehicle || Math.hypot(p.x - CX, p.z - CZ) > 35) { this.end(false, 'You left the clearing'); return; }
    if (this.groundCd > 0) this.groundCd -= d;

    // The cone sweeps the four rods on a slow Lissajous path.
    this.coneX = CX + Math.sin(this.t * 0.55) * 7;
    this.coneZ = ROD_Z + Math.sin(this.t * 0.83 + 1.7) * 3.2;
    if (this.cone) this.cone.position.set(this.coneX, this.gy + 19, this.coneZ);
    let hit = -1;
    for (let r = 0; r < ROD_DX.length; r++) {
      if (Math.hypot(CX + ROD_DX[r] - this.coneX, ROD_Z - this.coneZ) < HIT_R) { hit = r; break; }
    }
    if (hit !== this.hitRod) {
      this.hitRod = hit;
      if (this.tips) for (let r = 0; r < ROD_DX.length; r++) this.tips.setColorAt(r, _tipColor.setHex(r === hit ? GOLD : 0x6b6f66));
      this.ring?.setColor(hit >= 0 ? GOLD : 0x6b6f66);
    }
    if (this.glowMat) this.glowMat.emissiveIntensity = 1.8 + Math.sin(this.t * 12) * 0.6;
    this.game.frameBlips.push(this.blip);
    for (let r = 0; r < ROD_DX.length; r++) {
      const rx = CX + ROD_DX[r];
      if (Math.hypot(p.x - rx, p.z - ROD_Z) > 4.5) continue;
      (this.game as any).interact?.offer({
        id: `rod-spark-ground-${r}`, x: rx, y: this.rodY[r] + 1, z: ROD_Z, r: 4.5, priority: 5,
        label: r === hit ? `Ground rod ${r + 1} - IN THE CONE! ${this.sparks}/${NEED}` : `Ground rod ${r + 1} - dark, wait for the cone ${this.sparks}/${NEED}`,
        act: () => this.ground(r),
      });
    }
    this.setHud(`${hit >= 0 ? `CONE ON ROD ${hit + 1} - GROUND NOW` : 'CONE MOVING - WAIT FOR A ROD'} - ${this.sparks}/${NEED} sparks - ${Math.ceil(this.left)}s`);
  }

  dispose() {
    this.disposed = true; this.active = false;
    if (this.prevWeather) {
      const wx = (this.game as any).weather;
      if (wx && typeof wx.setWeather === 'function') { try { wx.auto = this.prevAuto; wx.setWeather(this.prevWeather, false); } catch { /* ignore */ } }
      this.prevWeather = null;
    }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car && this.game.vehicles?.includes(this.car)) {
      try { this.game.removeVehicle(this.car); } catch { /* streamer may own it now */ }
    }
    this.car = null;
    this.ring?.remove(); this.ring = null;
    this.tips?.dispose(); this.tips = null;
    this.glowMat?.dispose(); this.glowMat = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).countrysideFarNorthRodSpark;
  }
}
