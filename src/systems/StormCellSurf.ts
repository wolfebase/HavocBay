import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

// Storm Cell Surf (S4343): the wall is the wave. A 150 s surf on the Neon
// Strip pavement: the rain wall rises for a few seconds, then breaks. Tap to
// ride only while the wall is rising - a clean ride counts toward 6; a ride
// on a broken wall costs 10 s. Six clean rides bank PAY.job.
const CX = 258, CZ = 54; // front at 258, 54: pavement east of street x = 246, ground y 0, flat
const NEAR = 300;
const RUN_S = 150, NEED = 6, BREAK_COST = 10;
const RISE_S = 3.5, PERIOD = 6; // rising 3.5 s, then broken for the rest of the cycle
const WALL_MIN = 1.2, WALL_MAX = 6.8;
const _pos = new THREE.Vector3(CX, 2, CZ);

export class StormCellSurf implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private cycleT = 0;
  private wallH = WALL_MIN;
  private rising = false;
  private rides = 0;
  private brokenRides = 0;
  private rideCool = 0;
  private rodeThisRise = false;
  private hudAcc = 0;
  private ringFlash = 0;
  private wall!: THREE.Mesh;
  private lamp!: THREE.Mesh;
  private glow!: THREE.MeshStandardMaterial;
  private myGeos: THREE.BufferGeometry[] = [];
  private ring: InstHandle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ff4fa3', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private savedWeather: string | null = null;
  private stormApplied = false;

  constructor(private game: Game) {
    (game as any).stormCellSurf = this;
    this.group.name = 'storm-cell-surf';
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.buildTower();
    this.buildWall();
    props.add(this.group, 'neon', { x: CX, y: 4.6, z: CZ + 1.5, rotY: -Math.PI / 2, text: 'STORM', color: 0xff4fa3 });
    props.add(this.runGroup, 'lamp', { x: CX + 4, z: CZ - 4, color: 0xffe0b0 });
    props.add(this.runGroup, 'floodlight', { x: CX + 4, z: CZ + 4, rotY: -Math.PI / 2, color: 0x7fe8ff });
    props.add(this.runGroup, 'sign', { x: CX + 4, z: CZ - 2, rotY: -Math.PI / 2, text: 'STORM\nSURF', color: 0xff4fa3 });
    props.add(this.runGroup, 'cones', { x: CX + 4, z: CZ + 6, rotY: Math.PI / 2, color: 0xff7a2a });
    props.add(this.runGroup, 'stall', { x: CX + 3.5, z: CZ - 7, rotY: -Math.PI / 2, text: 'STORM SURF', color: 0x7fe8ff });
    this.runGroup.visible = false;
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x7fe8ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfeaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down'); });
  }

  private part(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
    g.translate(x, y, z);
    const n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    const c = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    parts.push(g);
  }

  private buildTower() {
    // One merged mesh: galvanised 7 m lattice tower, white weather box,
    // warm-white STORM board, and the wall rail along the pavement.
    const parts: THREE.BufferGeometry[] = [];
    const steel = 0x9aa3ab, dark = 0x2e3438, white = 0xf2efe6, warm = 0xffe8b8;
    this.part(parts, 2.4, 0.18, 2.4, CX, 0.09, CZ, dark); // dark foot
    for (const sx of [-0.95, 0.95]) for (const sz of [-0.95, 0.95])
      this.part(parts, 0.15, 7, 0.15, CX + sx, 3.5, CZ + sz, steel);
    for (const y of [1.75, 3.5, 5.25]) { // lattice rings
      this.part(parts, 2.05, 0.1, 0.1, CX, y, CZ - 0.95, steel);
      this.part(parts, 2.05, 0.1, 0.1, CX, y, CZ + 0.95, steel);
      this.part(parts, 0.1, 0.1, 2.05, CX - 0.95, y, CZ, steel);
      this.part(parts, 0.1, 0.1, 2.05, CX + 0.95, y, CZ, steel);
    }
    for (const sz of [-0.95, 0.95]) { // diagonal braces, front and back faces
      this.part(parts, 2.7, 0.09, 0.09, CX, 2.62, CZ + sz, steel, 0, 0, 0.65);
      this.part(parts, 2.7, 0.09, 0.09, CX, 2.62, CZ + sz, steel, 0, 0, -0.65);
      this.part(parts, 2.7, 0.09, 0.09, CX, 4.37, CZ + sz, steel, 0, 0, 0.65);
      this.part(parts, 2.7, 0.09, 0.09, CX, 4.37, CZ + sz, steel, 0, 0, -0.65);
    }
    this.part(parts, 2.4, 0.15, 2.4, CX, 7.05, CZ, steel); // top platform
    this.part(parts, 0.09, 0.55, 0.09, CX - 1.1, 7.4, CZ - 1.1, steel);
    this.part(parts, 0.09, 0.55, 0.09, CX + 1.1, 7.4, CZ - 1.1, steel);
    this.part(parts, 0.09, 0.55, 0.09, CX - 1.1, 7.4, CZ + 1.1, steel);
    this.part(parts, 0.09, 0.55, 0.09, CX + 1.1, 7.4, CZ + 1.1, steel);
    this.part(parts, 2.7, 0.1, 2.7, CX, 7.72, CZ, steel); // roof
    this.part(parts, 0.9, 0.7, 0.6, CX, 5.9, CZ + 1.2, white); // weather box
    this.part(parts, 1.05, 0.08, 0.75, CX, 6.3, CZ + 1.2, dark);
    this.part(parts, 0.5, 0.06, 0.06, CX, 8.0, CZ, steel); // anemometer cross
    this.part(parts, 0.06, 0.06, 0.5, CX, 8.0, CZ, steel);
    this.part(parts, 0.06, 0.3, 0.06, CX, 7.9, CZ, steel);
    this.part(parts, 2.3, 0.55, 0.08, CX, 6.2, CZ + 1.55, warm); // warm-white STORM board behind the neon
    this.part(parts, 2.45, 0.08, 0.12, CX, 6.52, CZ + 1.55, dark);
    // Wall rail: one bar on posts, x just west of the tower, z 48..60.
    const rx = CX - 0.6;
    this.part(parts, 0.08, 0.08, 12, rx, 1.05, CZ, steel);
    for (let i = 0; i < 5; i++) {
      const z = CZ - 6 + i * 3;
      this.part(parts, 0.09, 1.05, 0.09, rx, 0.53, z, steel);
      this.part(parts, 0.3, 0.06, 0.3, rx, 0.03, z, dark);
    }
    const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.55 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.noBatch = true;
    this.group.add(mesh);
    this.glow = mats.unique({ color: 0x7fe8ff, roughness: 0.4, emissive: 0x35c8ff, emissiveIntensity: 0.6 }) as THREE.MeshStandardMaterial;
    const lg = new THREE.SphereGeometry(0.17, 12, 10);
    this.myGeos.push(lg);
    this.lamp = new THREE.Mesh(lg, this.glow);
    this.lamp.position.set(CX + 1.1, 7.55, CZ + 1.1);
    this.lamp.castShadow = false;
    this.group.add(this.lamp);
  }

  private buildWall() {
    // The wall is the wave: a cyan sheet whose height rises, then breaks.
    const geo = new THREE.BoxGeometry(0.25, 1, 12);
    this.myGeos.push(geo);
    this.wall = new THREE.Mesh(geo, this.glow);
    this.wall.position.set(CX - 0.6, WALL_MIN / 2, CZ);
    this.wall.scale.y = WALL_MIN;
    this.wall.visible = false;
    this.wall.castShadow = false;
    this.wall.userData.noBatch = true;
    this.wall.userData.hero = true;
    this.group.add(this.wall);
  }

  start() { this.startSurf(); }
  stop() { if (this.active) this.end(false, 'Surf called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy(): boolean { return this.active; }

  private startSurf() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'storm cell surf')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to surf`);
      return;
    }
    this.active = true;
    this.timeLeft = RUN_S;
    this.cycleT = 0;
    this.rides = 0;
    this.brokenRides = 0;
    this.rideCool = 0;
    this.rodeThisRise = false;
    this.wallH = WALL_MIN;
    this.wall.visible = true;
    this.runGroup.visible = true;
    try {
      const w = (this.game as any).weather;
      if (w && typeof w.setWeather === 'function') {
        this.savedWeather = typeof w.name === 'string' ? w.name : null;
        w.setWeather('storm', false);
        this.stormApplied = true;
      }
    } catch { this.stormApplied = false; }
    this.game.bus.emit('mission', { kind: 'start', id: 'storm-cell-surf', text: 'Ride the wall on the rise - 6 clean rides bank the surf' });
    this.game.hud.toast('STORM CELL SURF', `Wall rises, then breaks - ride the rise, 6 clean pays ${PAY.job} dollars`);
    this.playSfx('bong_001.ogg');
  }

  private restoreWeather() {
    if (!this.stormApplied) return;
    this.stormApplied = false;
    try {
      const w = (this.game as any).weather;
      if (w && typeof w.setWeather === 'function') w.setWeather(this.savedWeather ?? 'clear', false);
    } catch { /* weather optional */ }
  }

  private end(win: boolean, reason: string) {
    if (!this.active) return;
    this.active = false;
    this.wall.visible = false;
    this.runGroup.visible = false;
    this.setHud('');
    this.restoreWeather();
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'storm-cell-surf' });
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'storm cell surf - 6 clean rides' });
      this.game.hud.toast('SURF BANKED', `6 clean rides - +${PAY.job} dollars`);
    } else if (reason) this.game.hud.toast('SURF LOST', reason);
  }

  private ride() {
    if (!this.active || this.rideCool > 0) return;
    this.rideCool = this.rising ? 0.5 : 1;
    if (this.rising) {
      if (this.rodeThisRise) { this.game.hud.toast('ALREADY RODE', 'Wait for the next rise'); return; }
      this.rodeThisRise = true;
      this.rides++;
      this.ringFlash = 0.4;
      if (this.ring) this.ring.setColor(0xff4fa3);
      this.game.hud.toast('CLEAN RIDE', `${this.rides}/${NEED} on the rise`);
      this.playSfx('jump_001.ogg');
      if (this.rides >= NEED) this.end(true, '');
    } else {
      this.brokenRides++;
      this.timeLeft = Math.max(0, this.timeLeft - BREAK_COST);
      this.game.hud.toast('WALL BROKEN', `-${BREAK_COST} seconds - wait for the rise`);
      this.playSfx('error_004.ogg');
    }
  }

  private playSfx(name: string) {
    try { (this.game as any).audio?.play?.(`/assets/audio/kenney-interface-sounds/${name}`, { volume: 0.5, position: _pos }); } catch { /* sound optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private near(r: number): boolean {
    const p = this.game.player.position;
    return (p.x - CX) * (p.x - CX) + (p.z - CZ) * (p.z - CZ) < r * r;
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < NEAR * NEAR;
    this.group.visible = nearCam;
    if (!nearCam) return;
    this.rideCool = Math.max(0, this.rideCool - d);
    if (this.ringFlash > 0) {
      this.ringFlash -= d;
      if (this.ringFlash <= 0 && this.ring) this.ring.setColor(0x7fe8ff);
    }
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.end(false, `Time up - ${this.rides}/${NEED} clean rides`); return; }
      const wasRising = this.rising;
      this.cycleT += d;
      if (this.cycleT >= PERIOD) this.cycleT -= PERIOD;
      this.rising = this.cycleT < RISE_S;
      if (wasRising && !this.rising) this.rodeThisRise = false;
      const f = this.rising ? this.cycleT / RISE_S : 1 - (this.cycleT - RISE_S) / (PERIOD - RISE_S);
      this.wallH = WALL_MIN + (WALL_MAX - WALL_MIN) * f;
      this.wall.scale.y = this.wallH;
      this.wall.position.y = this.wallH / 2;
      this.glow.emissiveIntensity = this.rising ? 1.4 + 0.5 * f : 0.35;
      this.blip.x = CX - 0.6; this.blip.z = CZ;
      this.game.frameBlips.push(this.blip);
      this.hudAcc -= d;
      if (this.hudAcc <= 0) {
        this.hudAcc = 0.25;
        this.setHud(this.rising
          ? `STORM SURF ${this.rides}/${NEED} - WALL RISING - ${Math.ceil(this.timeLeft)}s`
          : `STORM SURF ${this.rides}/${NEED} - WALL BROKEN - ${Math.ceil(this.timeLeft)}s`);
      }
    } else {
      this.glow.emissiveIntensity = 0.6 + 0.3 * Math.sin(this.game.time * 2);
      this.setHud(this.near(8) ? `Storm Surf - ${PAY.petty} dollars in, 6 clean rides pay ${PAY.job}` : '');
    }

    const inter = (this.game as any).interact;
    if (!inter || typeof inter.offer !== 'function' || this.game.dead) return;
    if (!this.active) {
      if (this.near(8)) inter.offer({
        id: 'storm-cell-surf-start', x: CX, y: 1, z: CZ, r: 8, priority: 4,
        label: `Start Storm Surf - ${PAY.petty} dollars, 6 clean rides pay ${PAY.job} dollars`,
        act: () => this.startSurf(),
      });
    } else if (this.near(10)) {
      inter.offer({
        id: 'storm-cell-surf-ride', x: CX, y: 1, z: CZ, r: 10, priority: 5,
        label: this.rising ? 'Ride the rise - clean!' : `Wall broken - ride costs ${BREAK_COST}s`,
        act: () => this.ride(),
      });
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, rising: this.rising,
      wallH: +this.wallH.toFixed(2), rides: this.rides, brokenRides: this.brokenRides,
      timeLeft: Math.ceil(this.timeLeft), need: NEED,
      weather: (this.game as any).weather?.name ?? 'none', stormApplied: this.stormApplied,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.restoreWeather();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.glow?.dispose();
    this.ring?.remove();
    this.ring = null;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).stormCellSurf;
  }
}
