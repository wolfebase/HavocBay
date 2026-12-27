/**
 * S1327 Cable Car Chase - ride the cable, beat the rival.
 * 08:00-19:00, on foot at (82, 82): start a 4-minute chase. Your gondola
 * rides a straight cable north to (82, -38) and pauses at 4 blipped stops in
 * order; hold 1.5 s at each to swap cars (PAY.petty each, double when the
 * previous swap was under 40 s). The cable sways every 25 s - swapping
 * mid-sway costs 10 s - and a rival rider ped races the same stops; being
 * overtaken costs 10 s. Swap all 4 before the clock (and before the rival)
 * runs out to bank PAY.big. src/world/CableCars.ts exposes no public car or
 * cable getters (only debug()), so this builds its own scripted gondola on
 * a straight cable, checking game.cableCars with ?. first.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 82, CZ = 82; // cable line / anchor (the car stays on it)
const START_X = 93, START_Z = 93; // sidewalk platform: 11 m off both road lines
const NEAR = 300;
const DURATION = 240;
const HOLD_S = 1.5;
const PENALTY = 10;
const FAST_S = 40;
const SWAY_PERIOD = 25;
const OPEN_H = 8, CLOSE_H = 19;
const COOLDOWN = 20;
const DWELL_S = 10;
const CAR_SPEED = 1.0; // m/s along the cable
const A = { x: 82, y: 20, z: 82 };
const B = { x: 82, y: 16, z: -38 };
const LEN = 120; // cable length in metres
const HANG = 5.5; // cabin floor below the cable point

const STOPS: readonly (readonly [number, number])[] = [[82, 56], [82, 30], [82, 4], [82, -22]];
const RIVAL_GAP = 7; // rival ped walks on the ground, offset east of the cable

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) {
  return tint(flat(g.translate(x, y, z)), hex);
}

export class CableCarChase implements System {
  static anchor = { x: CX, z: CZ, r: 130 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private stopMeshes: THREE.Mesh[] = [];
  private car: THREE.Mesh | null = null;
  private cableLine: THREE.LineSegments | null = null;
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#22d8ff', size: 10 };
  private state: 'idle' | 'active' = 'idle';
  private target = 0; // stop the car is heading for / dwelling at
  private swaps = 0; // stops actually swapped (rival overtake compares to this)
  private sinceSwap = 0;
  private timeLeft = 0;
  private runT = 0;
  private carU = 0;
  private dwell = 0;
  private swayMid = false;
  private pollT = 0;
  private cooldown = 0;
  private rival: CharacterModel | null = null;
  private rivalDone = 0;
  private rivalT = 0;
  private rivalPenalizedFor = -1;
  private disposed = false;
  private _v = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).cableCarChase = this;
    this.group.name = 'cable-car-chase';
    this.dyn.name = 'cable-car-chase-dyn';
    this.dyn.visible = false;
    this.buildStatic();
    this.buildCar();
    this.buildStops();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    this.ring = inst.add('ring', { x: START_X, y: 0.06, z: START_Z, scale: 3, color: 0x22d8ff, owner: this.dyn, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#9beaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dyn.visible,
      swaps: this.swaps,
      rivalDone: this.rivalDone,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(),
      swayMid: this.swayMid,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private merge(parts: THREE.BufferGeometry[], mat: THREE.Material, parent: THREE.Group): THREE.Mesh | null {
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return null;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    parent.add(mesh);
    return mesh;
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    // Pylons stand on sidewalk corners (11 m off the road lines); high L-arms reach the cable at x=82.
    // B's foot is 16 m north of the cable: 13 m off the x=82 line and 13 m off the z=-41 street.
    for (const [ex, ey, ez] of [[A.x, A.y, A.z], [B.x, B.y, B.z]] as const) {
      const pz = ez + (ez >= 0 ? 11 : -16);
      const arm = Math.abs(pz - ez) + 0.4;
      parts.push(part(new THREE.BoxGeometry(0.7, ey, 0.7), 93, ey / 2, pz, 0x39434e));
      parts.push(part(new THREE.BoxGeometry(5, 0.6, 5), 93, ey + 0.3, pz, 0x8a5a30));
      parts.push(part(new THREE.BoxGeometry(5.4, 0.3, 5.4), 93, ey - 0.8, pz, 0x22d8ff));
      parts.push(part(new THREE.BoxGeometry(0.5, 0.5, arm), 93, ey, (ez + pz) / 2, 0x39434e));
      parts.push(part(new THREE.BoxGeometry(arm, 0.5, 0.5), 93 - arm / 2, ey, ez, 0x39434e));
    }
    // start platform on the sidewalk at (93, 93): 4.5 m wide, so its corners stay >8 m off both roads.
    parts.push(part(new THREE.BoxGeometry(4.5, 0.3, 4.5), START_X, 0.15, START_Z, 0x8a8f96));
    parts.push(part(new THREE.BoxGeometry(0.3, 3, 0.3), START_X - 2, 1.5, START_Z - 2, 0x4a3a28));
    parts.push(part(new THREE.BoxGeometry(0.3, 3, 0.3), START_X + 2, 1.5, START_Z - 2, 0x4a3a28));
    parts.push(part(new THREE.BoxGeometry(4.4, 0.15, 0.15), START_X, 3.1, START_Z - 2, 0x22d8ff));
    const mesh = this.merge(parts, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.1 }), this.group);
    if (mesh) mesh.name = 'cable-car-chase-pylons';
    // cable: one LineSegments with sag
    const pts: number[] = [];
    for (let i = 0; i < 24; i++) {
      const a = this.cablePoint(i / 24); const ax = a.x, ay = a.y, az = a.z;
      const b = this.cablePoint((i + 1) / 24);
      pts.push(ax, ay, az, b.x, b.y, b.z);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    this.geos.push(geo);
    this.cableLine = new THREE.LineSegments(geo, mats.basic({ color: 0x66d9ff, transparent: true, opacity: 0.85 }));
    this.cableLine.name = 'cable-car-chase-cable';
    this.cableLine.frustumCulled = false;
    this.group.add(this.cableLine);
  }

  private buildCar() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.18, HANG, 0.18), 0, -HANG / 2, 0, 0x8a939c));
    parts.push(part(new THREE.BoxGeometry(2.6, 0.16, 3.6), 0, -HANG + 1.3, 0, 0x8a939c));
    parts.push(part(new THREE.BoxGeometry(2.4, 2.2, 3.2), 0, -HANG + 1.1, 0, 0x22262e));
    parts.push(part(new THREE.BoxGeometry(2.2, 1.35, 3.0), 0, -HANG + 1.25, 0, 0x9adfff));
    parts.push(part(new THREE.BoxGeometry(2.8, 0.18, 3.7), 0, -HANG + 2.3, 0, 0xff3aa8));
    parts.push(part(new THREE.BoxGeometry(2.6, 0.08, 3.4), 0, -HANG + 0.02, 0, 0x1a1d22));
    for (const [sx, sz] of [[-1.2, -1.6], [1.2, -1.6], [-1.2, 1.6], [1.2, 1.6]] as const)
      parts.push(part(new THREE.BoxGeometry(0.09, 2.2, 0.09), sx, -HANG + 1.1, sz, sx < 0 ? 0x22d8ff : 0xff3aa8));
    const mesh = this.merge(parts, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.5 }), this.dyn);
    if (mesh) { mesh.matrixAutoUpdate = true; mesh.frustumCulled = false; mesh.name = 'cable-car-chase-gondola'; mesh.visible = false; this.car = mesh; }
  }

  private buildStops() {
    for (const [x, z] of STOPS) {
      const parts: THREE.BufferGeometry[] = [];
      parts.push(part(new THREE.BoxGeometry(0.5, 12, 0.5), x, 6, z, 0x39434e));
      parts.push(part(new THREE.BoxGeometry(4.4, 0.3, 4.4), x, 12.1, z, 0xffd23f));
      parts.push(part(new THREE.BoxGeometry(3.4, 0.5, 3.4), x, 0.25, z, 0x8a8f96));
      parts.push(part(new THREE.BoxGeometry(3.6, 0.15, 0.15), x, 3.2, z - 1.8, 0x22d8ff));
      const mesh = this.merge(parts, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.2 }), this.dyn);
      if (mesh) { mesh.visible = false; this.stopMeshes.push(mesh); }
    }
  }

  private cablePoint(u: number): THREE.Vector3 {
    return this._v.set(
      A.x + (B.x - A.x) * u,
      A.y + (B.y - A.y) * u - 4 * 4 * u * (1 - u),
      A.z + (B.z - A.z) * u,
    );
  }

  private stopU(i: number): number { return (CZ - STOPS[i][1]) / LEN; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('CABLE CHASE CLOSED', `Cable chases run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    try { if ((this.game as any).cableCars?.debug?.().active) this.game.hud.toast('CABLE CARS RUNNING', 'The skyline gondolas are busy - chase still rides its own cable'); } catch { /* optional */ }
    const p = this.game.player;
    this.state = 'active';
    this.target = 0; this.swaps = 0; this.timeLeft = DURATION; this.runT = 0;
    this.carU = 0; this.dwell = 0; this.sinceSwap = 0; this.pollT = 0; this.swayMid = false;
    this.rivalDone = 0; this.rivalT = 0; this.rivalPenalizedFor = -1;
    p.frozen = true;
    this.dyn.visible = true;
    this.stopMeshes.forEach((m) => { m.visible = true; });
    if (this.car) this.car.visible = true;
    this.markTarget();
    this.spawnRival();
    this.game.bus.emit('crime', { kind: 'cable-car-chase', heat: 20, position: p.position.clone() });
    this.game.bus.emit('mission', { kind: 'start', id: 'cable-car-chase', text: 'Swap 4 cable cars - beat the rival rider' });
    this.game.hud.toast('CABLE CAR CHASE', 'Ride the cable - hold to swap at each blipped stop');
  }

  private markTarget() {
    if (this.target >= STOPS.length) { this.ring.setVisible(false); return; }
    const [x, z] = STOPS[this.target];
    this.ring.set(x, 0.06, z, 3.5); this.ring.setColor(this.swaps === this.target ? 0x22d8ff : 0xffd23f);
    this.ring.setVisible(true);
    this.blip.x = x; this.blip.z = z;
  }

  private spawnRival() {
    if (this.rival) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.61));
      m.object.position.set(START_X, 0, START_Z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.dyn.add(m.object);
      this.rival = m;
    } catch { this.rival = null; }
  }

  private swap() {
    if (this.state !== 'active' || this.target >= STOPS.length || this.dwell <= 0) return;
    const fast = this.sinceSwap < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    const mid = this.swayMid;
    this.swaps++;
    this.sinceSwap = 0;
    this.game.bus.emit('cash', { amount: pay, reason: 'cable car swap' });
    if (mid) {
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      this.game.hud.toast(`STOP ${this.target + 1}/4 SWAPPED MID-SWAY`, `+${pay} dollars - -${PENALTY} seconds`);
    } else {
      this.game.hud.toast(`STOP ${this.target + 1}/4 SWAPPED`, `+${pay} dollars${fast ? ' (under 40 s - double)' : ''}`);
    }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.target++;
    this.dwell = 0;
    if (this.swaps >= STOPS.length) this.finish(true);
    else this.markTarget();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    const p = this.game.player;
    p.frozen = false; p.velocity.set(0, 0, 0);
    try { p.teleport(new THREE.Vector3(START_X, 0.2, START_Z)); } catch { /* gone */ }
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'cable car chase complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'cable-car-chase' });
      this.game.hud.toast('CHASE WON', `All 4 stops swapped - bonus +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'cable-car-chase' });
      this.game.hud.toast('CHASE OVER', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    if (this.rival) { this.dyn.remove(this.rival.object); this.rival = null; }
    this.stopMeshes.forEach((m) => { m.visible = false; });
    if (this.car) this.car.visible = false;
    this.dyn.visible = false;
    this.ring.setVisible(false);
  }

  private updateRival(dt: number) {
    this.rivalT += dt;
    // rival finishes a stop every ~32 s, slightly ahead of a slow player
    const need = 26 + this.rivalDone * 2;
    if (this.rivalDone < STOPS.length && this.rivalT >= need) {
      this.rivalT = 0;
      this.rivalDone++;
      if (this.rivalDone >= STOPS.length) { this.finish(false, 'The rival rider beat you to the last stop'); return; }
      if (this.rivalDone > this.swaps && this.rivalPenalizedFor !== this.rivalDone) {
        this.rivalPenalizedFor = this.rivalDone;
        this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
        this.game.hud.toast('OVERTAKEN BY THE RIVAL', `-${PENALTY} seconds`);
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      }
    }
    const r = this.rival;
    if (!r) return;
    const ti = Math.min(this.rivalDone, STOPS.length - 1);
    const tx = STOPS[ti][0] + RIVAL_GAP, tz = STOPS[ti][1];
    const dx = tx - r.object.position.x, dz = tz - r.object.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) return;
    r.object.position.x += (dx / dist) * 2.2 * dt;
    r.object.position.z += (dz / dist) * 2.2 * dt;
    r.object.rotation.y = Math.atan2(dx, dz);
    try { r.play('walk', 0); } catch { /* clip loading */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Chase over');
      this.setHud('');
      return;
    }
    if (this.state === 'active') {
      this.timeLeft -= dt; this.runT += dt; this.sinceSwap += dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
      this.pollT -= dt;
      if (this.pollT <= 0) {
        this.pollT = 1;
        this.swayMid = Math.abs(Math.sin((this.runT % SWAY_PERIOD) / SWAY_PERIOD * Math.PI * 2)) > 0.55;
      }
      // car travel / dwell
      if (this.target < STOPS.length) {
        const tu = this.stopU(this.target);
        if (this.dwell > 0) {
          this.dwell -= dt;
          if (this.dwell <= 0) { // sagged: stop missed, cable moves on
            this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
            this.game.hud.toast(`STOP ${this.target + 1}/4 SAGGED`, `No swap in time - -${PENALTY} seconds`);
            this.target++;
            if (this.target >= STOPS.length) { this.finish(false, 'Missed the last stop'); return; }
            this.markTarget();
          }
        } else if (this.carU < tu) {
          this.carU = Math.min(tu, this.carU + (CAR_SPEED / LEN) * dt);
          if (this.carU >= tu) { this.dwell = DWELL_S; this.game.hud.toast(`STOP ${this.target + 1}/4`, 'Hold to swap cars now'); }
        }
      }
      const cp = this.cablePoint(this.carU);
      const swayRoll = Math.sin((this.runT % SWAY_PERIOD) / SWAY_PERIOD * Math.PI * 2) * (this.swayMid ? 0.09 : 0.03);
      if (this.car) {
        this.car.position.set(cp.x, cp.y, cp.z);
        this.car.rotation.set(swayRoll, 0, Math.cos((this.runT % SWAY_PERIOD) / SWAY_PERIOD * Math.PI * 2) * 0.05);
      }
      this.game.player.teleport(this._v.set(cp.x, cp.y - HANG + 0.94, cp.z));
      this.game.player.facing = Math.PI; // facing north along the cable
      this.updateRival(dt);
      if (this.state !== 'active') return;
      const [nx, nz] = STOPS[this.target];
      this.blip.x = nx; this.blip.z = nz;
      this.game.frameBlips.push(this.blip);
      const secs = Math.ceil(this.timeLeft);
      this.setHud(`CABLE CHASE - stop ${Math.min(this.target + 1, 4)}/4 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - rival ${this.rivalDone}/4${this.dwell > 0 ? ` - SWAP NOW${this.swayMid ? ' (MID-SWAY: -10 s)' : ''}` : ' - riding'}`);
      if (this.dwell > 0) {
        const inter = (this.game as any).interact;
        if (inter) inter.offer({
          id: 'cable-car-chase-swap', x: nx, y: 1, z: nz, r: 12, priority: 9, hold: HOLD_S,
          label: `Hold to swap car ${this.target + 1}/4 - ${this.sinceSwap < FAST_S ? PAY.petty * 2 : PAY.petty} dollars${this.swayMid ? ' (mid-sway: -10 s)' : ''}`,
          act: () => this.swap(),
        });
      }
      return;
    }

    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const inter = (this.game as any).interact;
    if (!this.hoursOpen()) {
      this.setHud(`CABLE CHASES ${OPEN_H}:00-${CLOSE_H}:00`);
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - START_X, p.z - START_Z) < 5) {
        inter.offer({
          id: 'cable-car-chase-closed', x: START_X, y: 1, z: START_Z, r: 5, priority: 3,
          label: `Cable chases ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.game.hud.toast('CABLE CHASE CLOSED', `Cable chases run ${OPEN_H}:00-${CLOSE_H}:00`),
        });
      }
      return;
    }
    this.setHud(this.cooldown > 0 ? `CABLE CHASE - next gondola in ${Math.ceil(this.cooldown)}s` : `CABLE CHASE - 4 stops, finish pays ${PAY.big} dollars`);
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - START_X, p.z - START_Z) < 5) {
      inter.offer({
        id: 'cable-car-chase-start', x: START_X, y: 1, z: START_Z, r: 5, priority: 8,
        label: `Start cable car chase - 4 stops, ${PAY.big} dollars`,
        act: () => this.start(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    if (this.state === 'active') {
      this.state = 'idle';
      try { this.game.player.frozen = false; } catch { /* gone */ }
    }
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).cableCarChase;
  }
}
