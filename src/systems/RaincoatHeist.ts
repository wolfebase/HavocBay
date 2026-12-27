import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { inst } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { Getaway } from './Getaway';

const CX = 382, CZ = -104;
const LINE_X0 = 376.5, LINE_X1 = 387.5; // drying lines in the back yard
const LINES = [{ z: -106, y: 2.6 }, { z: -104, y: 2.2 }, { z: -102, y: 1.8 }]; // three lines, three heights
const LINE_Z = -104; // middle line, kept for the start-offer blip fallback
const START_X = 382, START_Z = -98; // stall / start offer, north of the lines
const NEAR = 300;
const RUN_S = 240;
const N_COATS = 15;
const COAT_COLORS = [0xd8b34a, 0xb04a3a, 0x2e4a7a, 0x4a7a5a]; // faded yellow, red, navy, green
const THRESH = [0.22, 0.42, 0.55, 0.68, 0.8]; // by slot along a line: first slot flaps first

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

interface Coat { x: number; z: number; y: number; taken: boolean; flap: number; }
interface CoatMesh { mesh: THREE.InstancedMesh; local: number; }

// One detailed raincoat (origin at the hook, hanging down -y): rounded shoulders,
// two sleeves, a hood and a hem. White/grey vertex tints so the instance colour
// paints each coat in its faded colour.
function coatGeometry(): THREE.BufferGeometry | null {
  const parts: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => {
    if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
    g.scale(sx, sy, sz); g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex));
  };
  add(new THREE.CylinderGeometry(0.30, 0.38, 1.15, 10), 0xffffff, 0, -0.68, 0, 0, 0, 0, 1, 1, 0.55); // torso
  add(new THREE.SphereGeometry(0.30, 12, 8), 0xffffff, 0, -0.16, 0, 0, 0, 0, 1.15, 0.55, 0.6); // shoulders
  add(new THREE.CylinderGeometry(0.09, 0.10, 0.85, 8), 0xeeeeee, -0.40, -0.55, 0, 0, 0, 0.18, 1, 1, 0.7); // left sleeve
  add(new THREE.CylinderGeometry(0.09, 0.10, 0.85, 8), 0xeeeeee, 0.40, -0.55, 0, 0, 0, -0.18, 1, 1, 0.7); // right sleeve
  add(new THREE.CylinderGeometry(0.19, 0.22, 0.14, 10), 0xdddddd, 0, -0.06, 0); // collar
  add(new THREE.SphereGeometry(0.17, 12, 8), 0xffffff, 0, 0.04, 0, 0, 0, 0, 1, 0.7, 0.6); // hood
  add(new THREE.TorusGeometry(0.13, 0.05, 8, 12, Math.PI), 0xcccccc, 0, 0.10, 0, 0, 0, 0, 1, 1, 0.7); // hood rim
  add(new THREE.CylinderGeometry(0.38, 0.40, 0.09, 12), 0xbbbbbb, 0, -1.26, 0, 0, 0, 0, 1, 1, 0.55); // hem
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return geo;
}
interface Watcher { model: CharacterModel; x: number; z: number; yaw: number; phase: number; }

export class RaincoatHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: START_X, z: START_Z, color: '#ffd23f', size: 9 };
  private coatMeshes: CoatMesh[] = [];
  private coatGeo: THREE.BufferGeometry | null = null;
  private puddle: ReturnType<typeof inst.add> | null = null;
  private ring: ReturnType<typeof inst.add> | null = null;
  private lineGeo: THREE.BufferGeometry | null = null;
  private coatsData: Coat[] = [];
  private watchers: Watcher[] = [];
  private running = false;
  private timeLeft = 0;
  private grabbed = 0;
  private gust = 0; // 0..1, refreshed 1 Hz from game.weather?.wind plus a local gust timer
  private gustNext = 6; // seconds until the next local gust burst
  private gustRemain = 0;
  private gustAcc = 0;
  private sway = 0;
  private lastWindKey = '';

  private getaway: Getaway;
  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[399, -175, 'the coal hatch'], [382, -257, 'the garden gate'], [356, -312, 'the ice cellar']], 110, 'raincoats');
    (game as any).raincoatHeist = this;
    this.group.name = 'raincoat-heist';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    for (const ln of LINES) for (let slot = 0; slot < 5; slot++) this.coatsData.push({ x: 350 + slot * 2.2, z: ln.z, y: ln.y, taken: false, flap: 0 });
    this.build();
    this.makeWatchers();
    this.buildCoats();
    this.refreshCoats(true);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'raincoats', name: 'COATS', glyph: 'C', bg: '#2a6fd8',
      rows: () => [
        { t: 'Raincoat Heist', s: this.running ? `Grabbed ${this.grabbed}/15 - ${Math.ceil(this.timeLeft)}s left` : 'Open 20:00-01:00 at 382, -98', c: '#ffd23f' },
        { t: 'Grab the drying lines', s: `Still coats pay ${PAY.job} dollars, all 15 bank ${PAY.heist}`, act: () => this.start() },
      ],
    });
  }

  private build() {
    props.add(this.group, 'stall', { x: START_X, z: START_Z, text: 'COATS', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: START_X, z: START_Z - 9 });
    // one merged mesh: two posts + three drying lines at 1.8 / 2.2 / 2.6 m + 15 pegs
    const parts: THREE.BufferGeometry[] = [];
    for (const px of [LINE_X0, LINE_X1]) {
      const post = new THREE.BoxGeometry(0.18, 2.95, 0.18).toNonIndexed(); post.translate(px, 1.475, LINE_Z); parts.push(tint(post, 0x6b4a33));
      const cap = new THREE.BoxGeometry(0.5, 0.1, 0.5).toNonIndexed(); cap.translate(px, 2.95, LINE_Z); parts.push(tint(cap, 0x3a2a18));
    }
    for (const ln of LINES) {
      const line = new THREE.BoxGeometry(LINE_X1 - LINE_X0, 0.05, 0.05).toNonIndexed(); line.translate((LINE_X0 + LINE_X1) / 2, ln.y, ln.z); parts.push(tint(line, 0xd8d8d8));
      for (let slot = 0; slot < 5; slot++) {
        const peg = new THREE.BoxGeometry(0.06, 0.22, 0.06).toNonIndexed();
        peg.translate(350 + slot * 2.2, ln.y - 0.1, ln.z);
        parts.push(tint(peg, 0xb8924e));
      }
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.lineGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.userData.hero = true;
      this.group.add(mesh);
    }
    this.puddle = inst.add('disc', { x: CX, y: 0.04, z: LINE_Z, sx: 6.5, sz: 3.4, color: 0x4a5a66, owner: this.group });
    this.ring = inst.add('ring', { x: START_X, y: 0.06, z: START_Z, scale: 1.6, color: 0xffd23f, owner: this.group });
  }

  private buildCoats() {
    const geo = coatGeometry();
    if (!geo) return;
    this.coatGeo = geo;
    const counts = COAT_COLORS.map((_, ci) => this.coatsData.filter((_, i) => i % COAT_COLORS.length === ci).length);
    const mat = mats.std({ vertexColors: true, roughness: 0.9 });
    const nextLocal = counts.map(() => 0);
    for (let ci = 0; ci < COAT_COLORS.length; ci++) {
      if (!counts[ci]) continue;
      const mesh = new THREE.InstancedMesh(geo, mat, counts[ci]);
      mesh.castShadow = false; mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.group.add(mesh);
      for (let i = 0; i < this.coatsData.length; i++) {
        if (i % COAT_COLORS.length !== ci) continue;
        this.coatMeshes[i] = { mesh, local: nextLocal[ci]++ };
      }
    }
    for (let i = 0; i < this.coatsData.length; i++) {
      const cm = this.coatMeshes[i];
      if (cm) cm.mesh.setColorAt(cm.local, _c.setHex(COAT_COLORS[i % COAT_COLORS.length]));
    }
  }

  private hideCoat(i: number) {
    const cm = this.coatMeshes[i];
    if (!cm) return;
    _m.makeScale(0, 0, 0);
    cm.mesh.setMatrixAt(cm.local, _m);
    cm.mesh.instanceMatrix.needsUpdate = true;
  }

  private makeWatchers() {
    const spots: [number, number][] = [[START_X + 2.5, START_Z + 2], [START_X - 3, START_Z - 3], [START_X + 1, START_Z + 6]];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.25 + i * 0.13));
      m.object.position.set(spots[i][0], 0, spots[i][1]);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.watchers.push({ model: m, x: spots[i][0], z: spots[i][1], yaw: Math.PI, phase: i * 2.1 });
    }
  }

  private openNow(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 1; }

  start() {
    if (this.running || this.disposed) return;
    this.running = true;
    this.timeLeft = RUN_S; this.grabbed = 0;
    for (const c of this.coatsData) c.taken = false;
    this.refreshCoats(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'raincoat-heist', text: 'Grab all 15 coats - only when the wind is still, then get away' });
    this.game.hud.toast('RAINCOAT HEIST', `15 coats, ${RUN_S / 60} minutes - grab only when still. Key coat pays most, flaps first.`);
    try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
  }

  stop(pass: boolean) {
    if (!this.running) return;
    this.getaway.stop();
    this.running = false;
    this.setHud('');
    if (this.ring) { this.ring.set(START_X, 0.06, START_Z, 1.6); this.ring.setVisible(false); }
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'raincoat-heist' });
  }

  busy() { return this.running; }

  private still(i: number): boolean { return !this.coatsData[i].taken && this.gust <= THRESH[i % THRESH.length]; }

  private nextCoat(): number {
    for (let i = 0; i < N_COATS; i++) if (!this.coatsData[i].taken) return i;
    return -1;
  }

  private refreshCoats(force = false) {
    if (force) for (let i = 0; i < N_COATS; i++) {
      const cm = this.coatMeshes[i];
      if (!cm || this.coatsData[i].taken) continue;
      _m.compose(_p.set(this.coatsData[i].x, this.coatsData[i].y, this.coatsData[i].z), _q.identity(), _s);
      cm.mesh.setMatrixAt(cm.local, _m);
      cm.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  private grab(i: number) {
    if (!this.running || this.disposed || i < 0 || i >= N_COATS || this.coatsData[i].taken) return;
    const key = i === 0;
    const pay = key ? PAY.job : PAY.petty;
    this.coatsData[i].taken = true; this.grabbed++;
    if (this.still(i) || this.gust <= THRESH[i % THRESH.length]) {
      this.game.bus.emit('cash', { amount: pay, reason: key ? 'key raincoat (still)' : 'raincoat (still)' });
      this.game.hud.toast(key ? 'KEY COAT - STILL!' : `COAT ${this.grabbed}/15 - STILL`, `+${pay} dollars`);
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try { this.game.wanted?.addHeat?.(15); } catch { /* wanted optional */ }
      this.game.bus.emit('cash', { amount: pay, reason: key ? 'key raincoat (gust)' : 'raincoat (gust)' });
      this.game.hud.toast('GRABBED IN A GUST!', `+${pay} dollars, -10 seconds, +15 heat`);
      try { (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/bump_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
    }
    this.hideCoat(i);
    if (this.grabbed >= N_COATS) {
      if (this.ring) this.ring.setVisible(false); this.setHud('');
      this.getaway.start(() => {
        this.game.bus.emit('cash', { amount: PAY.heist, reason: 'raincoat heist' });
        this.game.hud.toast('HEIST BANKED', `All 15 coats - bonus +${PAY.heist} dollars`);
        this.stop(true);
      }, () => this.stop(false));
      return;
    }
    this.lastWindKey = '';
  }

  private offer() {
    const p = this.game.player.position;
    if (this.game.dead || this.game.player.vehicle) return;
    if (this.running) {
      let best = -1, bestD = 2.6 * 2.6;
      for (let i = 0; i < N_COATS; i++) {
        if (this.coatsData[i].taken) continue;
        const d = (p.x - this.coatsData[i].x) ** 2 + (p.z - this.coatsData[i].z) ** 2;
        if (d < bestD) { bestD = d; best = i; }
      }
      if (best >= 0) {
        const still = this.gust <= THRESH[best % THRESH.length];
        (this.game as any).interact?.offer({
          id: 'raincoat-grab', x: this.coatsData[best].x, y: 1, z: this.coatsData[best].z, r: 2.6, priority: 6,
          label: still ? `Grab ${best === 0 ? 'key ' : ''}coat - still, ${best === 0 ? PAY.gig : PAY.job} dollars` : 'Grab coat - GUSTING, -10s +15 heat',
          act: () => this.grab(best),
        });
      }
      return;
    }
    if ((p.x - START_X) ** 2 + (p.z - START_Z) ** 2 > 10 * 10) return;
    if (!this.openNow()) {
      this.setHud('COATS  20:00-01:00');
      (this.game as any).interact?.offer({
        id: 'raincoat-closed', x: START_X, y: 1, z: START_Z, r: 9, priority: 3,
        label: 'Raincoat Heist - closed, opens 20:00',
        act: () => this.game.hud.toast('CLOSED', 'Raincoat Heist runs 20:00-01:00'),
      });
      return;
    }
    this.setHud('');
    (this.game as any).interact?.offer({
      id: 'raincoat-start', x: START_X, y: 1, z: START_Z, r: 9, priority: 5,
      label: `Raincoat Heist - 15 coats, up to ${PAY.heist} dollars`,
      act: () => this.start(),
    });
  }

  private stepGust(dt: number) {
    this.gustAcc += dt;
    if (this.gustAcc < 1) return;
    this.gustAcc = 0;
    if (this.gustRemain > 0) this.gustRemain -= 1;
    else {
      this.gustNext -= 1;
      if (this.gustNext <= 0) { this.gustRemain = 3 + Math.floor(Math.random() * 3); this.gustNext = 7 + Math.floor(Math.random() * 6); }
    }
    const w = (this.game as any).weather as { wind?: THREE.Vector3; cur?: { wind?: number } } | undefined;
    const windLen = w?.wind ? Math.hypot(w.wind.x, w.wind.z) : 0;
    const windParam = w?.cur?.wind ?? 0.15;
    let g = Math.max((windLen - 2.2) / 4.5, windParam * 0.9 - 0.15);
    if (this.gustRemain > 0) g = Math.max(g, 0.75 + Math.random() * 0.25);
    this.gust = Math.max(0, Math.min(1, g));
  }

  private stepCoats(dt: number) {
    if (!this.coatMeshes.length) return;
    this.sway += dt;
    for (let i = 0; i < N_COATS; i++) {
      const c = this.coatsData[i];
      const cm = this.coatMeshes[i];
      if (!cm || c.taken) continue;
      const target = this.gust > THRESH[i % THRESH.length] ? 1 : this.gust * 0.12;
      c.flap += (target - c.flap) * Math.min(1, dt * (target > c.flap ? 6 : 3));
      const amp = 0.05 + c.flap * 0.5;
      const ph = this.sway * (2.6 + c.flap * 3) + i * 1.3;
      _e.set(Math.sin(ph) * amp, Math.sin(ph * 0.7 + i) * amp * 0.4, Math.cos(ph * 0.9) * amp * 0.5);
      _q.setFromEuler(_e);
      _p.set(c.x, c.y, c.z);
      _m.compose(_p, _q, _s);
      cm.mesh.setMatrixAt(cm.local, _m);
    }
    for (const cm of this.coatMeshes) if (cm) cm.mesh.instanceMatrix.needsUpdate = true;
  }

  private stepWatchers(dt: number, camDist: number) {
    if (camDist >= 120) return;
    for (const w of this.watchers) {
      const nx = w.x + Math.sin(this.game.time * 0.25 + w.phase) * 0.8;
      const nz = w.z + Math.cos(this.game.time * 0.2 + w.phase) * 0.6;
      w.model.object.position.set(nx, 0, nz);
      w.model.object.rotation.y = w.yaw + Math.sin(this.game.time * 0.15 + w.phase) * 0.5;
      w.model.locomote(0.4);
      w.model.update(dt);
    }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const distSq = dx * dx + dz * dz;
    this.group.visible = distSq < NEAR * NEAR;
    if (!this.group.visible) return;
    const camDist = Math.sqrt(distSq);
    this.stepGust(dt);
    this.stepCoats(Math.min(dt, 0.05));
    this.stepWatchers(dt, camDist);
    this.offer();
    if (!this.running) {
      if (this.ring) this.ring.setVisible(this.openNow());
      this.setHud(this.lastHud === 'COATS  20:00-01:00' && !this.openNow() ? this.lastHud : this.openNow() ? '' : this.lastHud);
      return;
    }
    const ni = this.nextCoat();
    if (ni >= 0) {
      this.blip.x = this.coatsData[ni].x; this.blip.z = this.coatsData[ni].z;
      this.game.frameBlips.push(this.blip);
      if (this.ring) {
        const key = `${ni}:${this.gust <= THRESH[ni % THRESH.length] ? 's' : 'g'}`;
        if (key !== this.lastWindKey) {
          this.lastWindKey = key;
          this.ring.set(this.coatsData[ni].x, 0.06, this.coatsData[ni].z, 1.2);
          this.ring.setColor(this.gust <= THRESH[ni % THRESH.length] ? 0x3cdc5a : 0xff4444);
          this.ring.setVisible(true);
        }
      }
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      this.timeLeft = 0;
      this.game.hud.toast('TIME UP', `${this.grabbed} of 15 coats grabbed`);
      this.stop(false);
      return;
    }
    const calm = ni >= 0 && this.gust <= THRESH[ni % THRESH.length];
    this.setHud(`COATS ${this.grabbed}/15  ${Math.ceil(this.timeLeft)}s  ${calm ? 'WIND STILL - GRAB!' : 'GUSTING - WAIT'}`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.running, visible: this.group.visible, grabbed: this.grabbed, timeLeft: Math.round(this.timeLeft), gust: Math.round(this.gust * 100) / 100, coats: N_COATS, watchers: this.watchers.length, open: this.openNow() };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.running = false;
    for (const cm of this.coatMeshes) if (cm) this.group.remove(cm.mesh);
    this.coatMeshes.length = 0;
    this.coatGeo?.dispose();
    this.coatGeo = null;
    this.puddle?.remove();
    this.puddle = null;
    this.ring?.remove();
    this.ring = null;
    this.lineGeo?.dispose();
    this.lineGeo = null;
    this.game.gfx.scene.remove(this.group);
    this.watchers.length = 0;
    this.hud?.remove();
    delete (this.game as any).raincoatHeist;
  }
}
