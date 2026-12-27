/**
 * Dream Drive - the fog is the dream. A lap only counts while the dream fog
 * is still lifting; tap a lap on the fall and you lose 10 seconds, and wake
 * on the fall. One offer starts a 150-second run for PAY.petty: 6 clean laps
 * on the lift bank PAY.job. Garage front at 151,184 on the pavement west of
 * street x = 164. Show spot: 166,2,184 looking at 151,2,184.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 151, CZ = 184;
const NEAR = 300;
const RUN_T = 150;
const CYCLE = 14;          // fog cycle: 8 s lifting, 6 s falling
const RISE_T = 8;
const LAP_COOLDOWN = 1.6;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
// colour first, then size, then position, then rotations - all slots explicit
function part(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class DreamDrive implements System {
  static anchor = { x: CX, z: CZ, r: 30 };
  private group = new THREE.Group();
  private blip: Blip = { x: CX, z: CZ, color: '#ffd98a', size: 8 };
  private ring!: InstHandle;
  private fogSheet!: THREE.Mesh;
  private fogMat = mats.uniqueBasic({ color: 0xbfe8ff, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, fog: false });
  private lampMat = mats.unique({ color: 0x443c28, emissive: 0xffe9b0, emissiveIntensity: 1 });
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private car: Vehicle | null = null;
  private laps = 0;
  private timeLeft = RUN_T;
  private fogT = 0;
  private lapCd = 0;
  private wxHeld: string | null = null;
  private wxAuto: boolean | null = null;

  constructor(private game: Game) {
    (game as any).dreamDrive = this;
    this.group.name = 'dream-drive';
    game.gfx.scene.add(this.group);
    this.buildGarage();
    this.buildFogRail();
    // 6 PropKit props: DREAM neon, two lamps, floodlight, stall, crates
    props.add(this.group, 'neon', { x: 151.7, y: 4.6, z: CZ, rotY: Math.PI / 2, text: 'DREAM', color: 0xffd98a });
    props.add(this.group, 'lamp', { x: 152.4, z: CZ - 5 });
    props.add(this.group, 'lamp', { x: 152.4, z: CZ + 5 });
    props.add(this.group, 'floodlight', { x: 151.5, z: CZ + 7.5, rotY: Math.PI / 2 });
    props.add(this.group, 'stall', { x: 148.2, z: CZ - 5.5, rotY: Math.PI / 2, text: 'FOG LAP', color: 0xff4fa3 });
    props.add(this.group, 'crates', { x: 148.2, z: CZ + 5.5, rotY: 0.3, color: 0x8a6a40 });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0xff4fa3, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You woke up in the gutter'); });
  }

  private buildGarage() {
    const parts: THREE.BufferGeometry[] = [];
    // wall, pillars, lintel, recessed door with slats, roof, returns, skirt
    parts.push(part(0.6, 5, 14, CX, 2.5, CZ, 0x22242e));
    parts.push(part(0.7, 5, 2.4, CX + 0.1, 2.5, CZ - 6.2, 0x2b2e3a));
    parts.push(part(0.7, 5, 2.4, CX + 0.1, 2.5, CZ + 6.2, 0x2b2e3a));
    parts.push(part(0.7, 1.4, 8.4, CX + 0.1, 4.3, CZ, 0x2b2e3a));
    parts.push(part(0.3, 3.6, 8.4, CX - 0.4, 1.8, CZ, 0x101820));
    const slatCols = [0x2fd8ff, 0xff4fa3, 0x2fd8ff, 0xff4fa3];
    for (let i = 0; i < 4; i++) parts.push(part(0.1, 0.18, 8.2, CX - 0.05, 0.8 + i * 0.9, CZ, slatCols[i]));
    parts.push(part(2.6, 0.35, 15, CX - 0.2, 5.25, CZ, 0x17181f));
    parts.push(part(0.2, 0.25, 15, CX + 1.15, 5.0, CZ, 0xff4fa3));
    parts.push(part(2.2, 5, 0.6, CX - 1.1, 2.5, CZ - 6.6, 0x22242e));
    parts.push(part(2.2, 5, 0.6, CX - 1.1, 2.5, CZ + 6.6, 0x22242e));
    parts.push(part(0.8, 0.4, 14.2, CX, 0.2, CZ, 0x11131a));
    // sign board behind the neon, sloped awning over the door
    parts.push(part(0.3, 1.1, 10, CX + 0.2, 4.6, CZ, 0x14141c));
    parts.push(part(2.4, 0.12, 8.6, CX + 1.4, 3.55, CZ, 0xd94f8a, 0, 0, -0.32));
    parts.push(part(0.08, 0.08, 1.9, CX + 0.9, 3.0, CZ - 3.6, 0x3a3d4a, 0, 0, -0.32));
    parts.push(part(0.08, 0.08, 1.9, CX + 0.9, 3.0, CZ + 3.6, 0x3a3d4a, 0, 0, -0.32));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.1 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // front lamp: one small fixture on the one unique emissive material
    const lampGeo = new THREE.BoxGeometry(0.35, 0.35, 0.9);
    this.geos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX + 0.6, 3.1, CZ);
    lamp.matrixAutoUpdate = false; lamp.updateMatrix();
    this.group.add(lamp);
  }

  private buildFogRail() {
    const posts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 6; i++) posts.push(part(0.12, 1.1, 0.12, 152.8, 0.55, CZ - 6.5 + i * 2.6, 0x3a3d4a));
    posts.push(part(0.12, 0.12, 13.4, 152.8, 1.12, CZ, 0xff4fa3));
    posts.push(part(0.18, 0.18, 13.4, 152.8, 0.12, CZ, 0x2fd8ff));
    const railGeo = mergeGeometries(posts, false);
    posts.forEach((g) => g.dispose());
    if (railGeo) {
      this.geos.push(railGeo);
      const rail = new THREE.Mesh(railGeo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.4 }));
      rail.castShadow = false; rail.matrixAutoUpdate = false; rail.updateMatrix();
      this.group.add(rail);
    }
    // fog sheets on the rail: merged, animated as one mesh
    const sheets: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 6; i++) {
      const g = new THREE.BoxGeometry(0.08, 1, 2.1);
      const ng = g.index ? g.toNonIndexed() : g; ng.deleteAttribute('uv');
      ng.translate(152.8, 0, CZ - 6.5 + i * 2.6);
      sheets.push(ng); g.dispose();
    }
    const sheetGeo = mergeGeometries(sheets, false);
    sheets.forEach((g) => g.dispose());
    if (sheetGeo) {
      this.geos.push(sheetGeo);
      this.fogSheet = new THREE.Mesh(sheetGeo, this.fogMat);
      this.fogSheet.visible = false;
      this.fogSheet.castShadow = false;
      this.group.add(this.fogSheet);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private rising(): boolean { return this.fogT % CYCLE < RISE_T; }

  private fogLevel(): number {
    const p = this.fogT % CYCLE;
    return p < RISE_T ? p / RISE_T : 1 - (p - RISE_T) / (CYCLE - RISE_T);
  }

  private start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'dream drive fog lap')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to enter the dream`);
      return;
    }
    this.active = true;
    this.laps = 0;
    this.timeLeft = RUN_T;
    this.fogT = 0;
    this.lapCd = 0;
    this.fogSheet.visible = true;
    // a real car on the street (one lane east of the front), only while live
    try {
      this.car = this.game.spawnVehicle('sports', new THREE.Vector3(166.2, 0.9, CZ - 4), 0, 0xff4fa3);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    const w = (this.game as any).weather as { name?: string; auto?: boolean; setWeather?: (n: string, i?: boolean) => void } | undefined;
    if (w?.setWeather) {
      this.wxHeld = typeof w.name === 'string' ? w.name : null;
      this.wxAuto = w.auto !== false;
      try { w.auto = false; w.setWeather('fog', true); } catch { this.wxHeld = null; }
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'dream-drive', text: 'Lap only while the fog lifts - 6 clean laps' });
    this.game.hud.toast('DREAM FOG', 'Lap while the fog lifts. Falling fog costs 10 seconds.');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
  }

  private lap() {
    if (!this.active || this.lapCd > 0) return;
    this.lapCd = LAP_COOLDOWN;
    if (this.rising()) {
      this.laps++;
      this.game.hud.toast(`CLEAN LAP ${this.laps}/6`, 'The fog was lifting');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      if (this.laps >= 6) this.end(true, 'Six clean laps - awake and rich');
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('FOG FALLING', '-10 seconds - wait for the lift');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
    }
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'dream drive fog laps' });
      this.game.hud.toast('DREAM BANKED', `${PAY.job} dollars for 6 clean laps`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'dream-drive', text: why });
    } else {
      this.game.hud.toast('DREAM OVER', why);
      this.game.bus.emit('mission', { kind: 'fail', id: 'dream-drive', text: why });
    }
    const car = this.car; this.car = null;
    if (car && !car.destroyed) { try { this.game.removeVehicle(car); } catch { /* already gone */ } }
    const w = (this.game as any).weather as { auto?: boolean; setWeather?: (n: string, i?: boolean) => void } | undefined;
    if (this.wxHeld && w?.setWeather) { try { w.setWeather(this.wxHeld, true); if (this.wxAuto !== null) w.auto = this.wxAuto; } catch { /* weather optional */ } }
    this.wxHeld = null; this.wxAuto = null;
    if (this.fogSheet) this.fogSheet.visible = false;
    this.lampMat.emissiveIntensity = 1;
    this.setHud('');
  }

  stop() { if (this.active) this.end(false, 'Dream stopped'); }
  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, laps: this.laps, timeLeft: Math.max(0, Math.round(this.timeLeft)), fogRising: this.rising(), fogLevel: this.fogLevel() };
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (!this.active) {
      if (far) { this.group.visible = false; this.setHud(''); return; }
      this.group.visible = true;
      this.lampMat.emissiveIntensity = 0.8 + Math.sin(this.game.time * 2) * 0.25;
      const p = this.game.player.position;
      if (!this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 81) {
        (this.game as any).interact?.offer({
          id: 'dream-drive-start', x: CX, y: 1, z: CZ, r: 9, priority: 4, vehicleOk: true,
          label: `Fog lap - ${PAY.petty} dollars entry, 6 clean laps pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud('');
      return;
    }
    // active: keep the group (and its street car) visible whatever the camera does
    this.group.visible = true;
    if (this.car && this.car.destroyed) this.car = null;
    this.fogT += d;
    this.lapCd = Math.max(0, this.lapCd - d);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(false, 'The dream ran out'); return; }
    const lvl = this.fogLevel();
    if (this.fogSheet) {
      this.fogSheet.position.y = 0.4 + lvl * 1.5;
      this.fogSheet.scale.y = 0.5 + lvl * 0.9;
      this.fogMat.opacity = 0.12 + lvl * 0.35;
    }
    this.lampMat.emissiveIntensity = this.rising() ? 1.2 + lvl * 1.4 : 0.6 + (1 - lvl) * 0.4;
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    (this.game as any).interact?.offer({
      id: 'dream-drive-lap', x: p.x, y: p.y + 1, z: p.z, r: 6, priority: 5, vehicleOk: true,
      label: this.rising() ? `LAP - fog lifting (${this.laps}/6)` : `LAP - fog falling, -10 seconds (${this.laps}/6)`,
      act: () => this.lap(),
    });
    const mm = Math.floor(Math.max(0, this.timeLeft) / 60), ss = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`FOG LAP ${this.laps}/6 - ${this.rising() ? 'fog lifting' : 'fog falling'} - ${mm}:${String(ss).padStart(2, '0')}`);
  }

  dispose() {
    this.disposed = true;
    if (this.active) this.end(false, 'Dream closed');
    this.hud?.remove();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.fogMat.dispose();
    this.lampMat.dispose();
    delete (this.game as any).dreamDrive;
  }
}
