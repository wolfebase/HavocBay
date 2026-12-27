/**
 * S1323 Fox Den Dash - chase the foxes, win back the hen.
 * Outskirts den at (972, -389), 06:00-18:00, on foot: an interact offer
 * starts a 4-minute dash - corner 4 blipped foxes in order, hold 1.5 s at
 * each (PAY.petty, double under 40 s). Foxes bolt every 25 s (a corner
 * mid-bolt costs 10 s) and a hen ped guards the coop (caught within 3 m
 * costs 10 s). Finishing banks PAY.big and wins the hen back.
 * Perf: one inst fox batch (4 foxes x body + head), one hen ped, one
 * blip, 1 Hz bolt check, early return when the camera is over 350 m away.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 972, CZ = -389;
const NEAR = 350;
const DURATION = 240;
const HOLD_S = 1.5;
const CORNER_R = 4.5;
const START_R = 7;
const SPOT_R = 3;
const SPOT_COST = 10;
const BOLT_PERIOD = 25;
const BOLT_WINDOW = 6;
const FAST_PAY_S = 40;
const OPEN_H = 6, CLOSE_H = 18;
const COOLDOWN = 30;
const COOP_X = CX + 11, COOP_Z = CZ + 16;
const HEN_WPS: readonly (readonly [number, number])[] = [
  [COOP_X - 7, COOP_Z + 2], [COOP_X + 7, COOP_Z + 2], [COOP_X + 3, COOP_Z - 7], [COOP_X - 4, COOP_Z - 7],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) {
  g.translate(x, y, z); return tint(flat(g), hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  return part(new THREE.BoxGeometry(w, h, d), x, y, z, hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10) {
  return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, hex);
}
function ball(r: number, sx: number, sy: number, sz: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.SphereGeometry(r, 10, 8); g.scale(sx, sy, sz);
  return part(g, x, y, z, hex);
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

interface Fox { x: number; z: number; wx: number; wz: number; heading: number; phase: number; cornered: boolean }

export class FoxDenDash implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private foxes: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff8a3c', size: 9 };
  private geos: THREE.BufferGeometry[] = [];
  private hen: CharacterModel | null = null;
  private henWp = 0;
  private state: 'idle' | 'active' = 'idle';
  private foxList: Fox[] = [];
  private idx = 0;
  private timeLeft = 0;
  private foxAge = 0;
  private cooldown = 0;
  private boltT = BOLT_PERIOD;
  private boltAcc = 0;
  private boltActive = 0;
  private spotCd = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).foxDenDash = this;
    this.group.name = 'fox-den-dash';
    this.dynGroup.name = 'fox-den-dash-dyn';
    this.dynGroup.visible = false;
    this.buildKit();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff8a3c, owner: this.dynGroup, visible: false });
    this.foxes = inst.batch('sphere', 8, { owner: this.dynGroup, color: 0xd96a26 });
    this.foxes.visible = false;
    for (let i = 0; i < 4; i++) {
      this.foxes.setColorAt(i * 2, new THREE.Color(0xd96a26));
      this.foxes.setColorAt(i * 2 + 1, new THREE.Color(0xf6e3c0));
    }
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active', visible: this.group.visible || this.dynGroup.visible,
      state: this.state, cornered: this.idx, timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(), boltActive: this.boltActive > 0, boltIn: Math.ceil(this.boltT), hen: !!this.hen,
    };
  }

  private ground(x: number, z: number): number {
    try { const y = (this.game.city as any)?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat outskirts */ }
    return 4;
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const gy = this.ground(CX, CZ);
    parts.push(box(120, 0.08, 80, CX, gy + 0.04, CZ, 0x7a8f4a));
    // Fox den mounds.
    parts.push(ball(3.2, 1.6, 0.7, 1.2, CX - 14, gy + 0.4, CZ - 8, 0x8a6b45));
    parts.push(ball(2.4, 1.3, 0.6, 1.0, CX - 7, gy + 0.3, CZ + 5, 0x96754d));
    parts.push(cyl(0.7, 0.9, 0.6, CX - 14, gy + 0.3, CZ - 8, 0x2e2418, 8));
    parts.push(cyl(0.55, 0.7, 0.5, CX - 7, gy + 0.25, CZ + 5, 0x2e2418, 8));
    // Coop: walls, roof, door, perch and hay.
    const cy = this.ground(COOP_X, COOP_Z);
    parts.push(box(6, 2.2, 4.4, COOP_X, cy + 1.1, COOP_Z, 0xb98a52));
    parts.push(box(6.8, 0.25, 5.2, COOP_X, cy + 2.35, COOP_Z, 0x7a4a2a));
    parts.push(box(1.1, 1.5, 0.1, COOP_X - 1.2, cy + 0.75, COOP_Z + 2.25, 0x4a3420));
    parts.push(box(1.4, 0.1, 0.1, COOP_X + 1.4, cy + 0.9, COOP_Z + 2.25, 0x5a4630));
    parts.push(box(0.5, 0.5, 0.5, COOP_X + 1.4, cy + 1.15, COOP_Z + 2.25, 0xf6f1df));
    const hay = new THREE.CylinderGeometry(0.7, 0.7, 1.4, 10); hay.rotateZ(Math.PI / 2);
    parts.push(part(hay, COOP_X - 5, cy + 0.7, COOP_Z + 4, 0xd9b24a));
    // Fence posts + rails around the run.
    for (let i = 0; i < 9; i++) {
      const fx = CX - 32 + i * 8, fy = this.ground(fx, CZ - 22);
      parts.push(box(0.18, 1.1, 0.18, fx, fy + 0.55, CZ - 22, 0x6a4f30));
    }
    parts.push(box(64, 0.12, 0.12, CX, this.ground(CX, CZ - 22) + 0.85, CZ - 22, 0x8a6b45));
    // Bushes and trees.
    for (let i = 0; i < 6; i++) {
      const bx = CX - 36 + i * 15, bz = CZ + 22 - (i % 2) * 6, by = this.ground(bx, bz);
      parts.push(ball(1.1, 1.3, 0.8, 1.1, bx, by + 0.7, bz, 0x3f7a34));
    }
    for (const [tx, tz] of [[CX - 38, CZ + 6], [CX + 34, CZ - 12], [CX + 28, CZ + 26]] as const) {
      const ty = this.ground(tx, tz);
      parts.push(cyl(0.22, 0.3, 3.2, tx, ty + 1.6, tz, 0x5a4630, 8));
      parts.push(ball(2.2, 1, 1.15, 1, tx, ty + 4.2, tz, 0x3f7a34));
      parts.push(ball(1.5, 1, 1.1, 1, tx + 1.4, ty + 3.4, tz + 0.6, 0x4d8a3a));
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private ensureHen() {
    if (this.hen) return;
    try {
      const m = new CharacterModel(MODELS.woman);
      m.applyLook(randomLook('casual', true, () => 0.31));
      m.object.position.set(HEN_WPS[0][0], this.ground(HEN_WPS[0][0], HEN_WPS[0][1]), HEN_WPS[0][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.hen = m;
    } catch { this.hen = null; }
  }

  private pickWander(f: Fox) {
    const a = Math.random() * Math.PI * 2, r = 25 + Math.random() * 65;
    f.wx = CX + Math.cos(a) * r; f.wz = CZ + Math.sin(a) * r;
  }

  private startDash() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('DEN CLOSED', `Fox dashes run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const spots: readonly (readonly [number, number])[] = [[-34, -14], [30, -20], [-26, 22], [36, 18]];
    this.foxList = spots.map(([dx, dz], i) => {
      const f: Fox = { x: CX + dx, z: CZ + dz, wx: CX + dx, wz: CZ + dz, heading: i * 1.7, phase: i * 1.9, cornered: false };
      this.pickWander(f); return f;
    });
    this.idx = 0; this.timeLeft = DURATION; this.foxAge = 0;
    this.boltT = BOLT_PERIOD; this.boltAcc = 0; this.boltActive = 0; this.spotCd = 0;
    this.state = 'active';
    this.dynGroup.visible = true;
    this.foxes.visible = true;
    this.markTarget();
    this.ensureHen();
    this.game.bus.emit('mission', { kind: 'start', id: 'fox-den-dash', text: 'Corner 4 foxes and win back the hen' });
    this.game.hud.toast('FOX DEN DASH', 'Corner 4 foxes in 4 minutes - fast corners pay double');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private markTarget() {
    const f = this.foxList[this.idx];
    if (!f) return;
    this.ring.set(f.x, this.ground(f.x, f.z) + 0.06, f.z, 3);
    this.ring.setVisible(true);
    this.blip.x = f.x; this.blip.z = f.z;
  }

  private cornerFox() {
    if (this.state !== 'active') return;
    const f = this.foxList[this.idx];
    if (!f) return;
    const midBolt = this.boltActive > 0;
    const fast = this.foxAge < FAST_PAY_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    f.cornered = true;
    this.foxes.handles[this.idx * 2].setVisible(false);
    this.foxes.handles[this.idx * 2 + 1].setVisible(false);
    if (midBolt) {
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      this.game.hud.toast(`FOX ${this.idx + 1}/4 CORNERED`, `Mid-bolt! -${SPOT_COST}s, +${pay} dollars${fast ? ' (fast double)' : ''}`);
    } else {
      this.game.hud.toast(`FOX ${this.idx + 1}/4 CORNERED`, `+${pay} dollars${fast ? ' (fast double)' : ''}`);
    }
    this.game.bus.emit('cash', { amount: pay, reason: 'fox den corner' });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.idx++;
    if (this.idx >= this.foxList.length) this.finish(true);
    else { this.foxAge = 0; this.markTarget(); }
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'fox den dash complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'fox-den-dash' });
      this.game.hud.toast('HEN WON BACK', `All 4 foxes cornered - bonus +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'fox-den-dash' });
      this.game.hud.toast('FOX DEN DASH FAILED', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    this.dynGroup.visible = false;
    this.foxes.visible = false;
    this.ring.setVisible(false);
    for (const h of this.foxes.handles) h.setVisible(true);
  }

  private updateHen(dt: number) {
    const k = this.hen;
    if (!k) return;
    const [tx, tz] = HEN_WPS[this.henWp];
    const o = k.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.henWp = (this.henWp + 1) % HEN_WPS.length; return; }
    const speed = 1.6;
    o.position.x += (dx / dist) * speed * dt;
    o.position.z += (dz / dist) * speed * dt;
    o.position.y = this.ground(o.position.x, o.position.z);
    o.rotation.y = Math.atan2(dx, dz);
    try { k.play('walk', 0); } catch { /* clip loading */ }
    if (this.state !== 'active' || this.spotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < SPOT_R) {
      this.spotCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      this.game.hud.toast('HEN GUARD CAUGHT YOU', `-${SPOT_COST} seconds - the hen is not yours yet`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  private updateFoxes(dt: number) {
    const p = this.game.player.position;
    for (let i = 0; i < this.foxList.length; i++) {
      const f = this.foxList[i];
      if (f.cornered) continue;
      let tx = f.wx - f.x, tz = f.wz - f.z;
      const wDist = Math.hypot(tx, tz);
      if (wDist < 3) this.pickWander(f);
      else { tx /= wDist; tz /= wDist; }
      let speed = i === this.idx ? 3.4 : 2.6;
      const px = p.x - f.x, pz = p.z - f.z;
      const pDist = Math.hypot(px, pz);
      if (pDist < 20) {
        speed = this.boltActive > 0 ? 6.8 : 5.2;
        if (pDist > 0.01) { tx = -px / pDist; tz = -pz / pDist; }
      } else if (this.boltActive > 0) {
        speed = 5.0;
      }
      const fromDen = Math.hypot(f.x - CX, f.z - CZ);
      if (fromDen > 110) { tx = (CX - f.x) / fromDen; tz = (CZ - f.z) / fromDen; speed = 5.0; }
      f.x += tx * speed * dt; f.z += tz * speed * dt;
      f.heading = Math.atan2(tx, tz);
      const gy = this.ground(f.x, f.z);
      _q.setFromAxisAngle(_up, f.heading);
      _m.compose(_v.set(f.x, gy + 0.38, f.z), _q, _s.set(0.55, 0.38, 0.85));
      this.foxes.setMatrixAt(i * 2, _m);
      _v.set(f.x + Math.sin(f.heading) * 0.6, gy + 0.66, f.z + Math.cos(f.heading) * 0.6);
      _m.compose(_v, _q, _s.set(0.3, 0.3, 0.3));
      this.foxes.setMatrixAt(i * 2 + 1, _m);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Dash over');
      this.setHud('');
      return;
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar;
    if (this.state === 'active') {
      this.timeLeft -= dt;
      this.foxAge += dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the foxes kept the hen'); return; }
      // 1 Hz bolt check: countdown in whole seconds.
      this.boltAcc += dt;
      if (this.boltAcc >= 1) {
        this.boltAcc -= 1;
        this.boltT -= 1;
        if (this.boltT <= 0) {
          this.boltT = BOLT_PERIOD;
          this.boltActive = BOLT_WINDOW;
          this.game.shake = Math.max(this.game.shake, 0.25);
          this.game.hud.toast('FOXES BOLT!', 'The den bursts out - a corner now costs 10 seconds');
          try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
        }
      }
      if (this.boltActive > 0) this.boltActive -= dt;
      const f = this.foxList[this.idx];
      if (f) {
        this.blip.x = f.x; this.blip.z = f.z;
        this.setHud(`FOX ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left - bolt in ${Math.max(0, Math.ceil(this.boltT))}s${this.boltActive > 0 ? ' - BOLTING!' : ''}${this.foxAge < FAST_PAY_S ? ` - fast double ${Math.ceil(FAST_PAY_S - this.foxAge)}s` : ''}`);
      }
      this.game.frameBlips.push(this.blip);
      if (camFar) return;
      this.updateHen(dt);
      this.updateFoxes(dt);
      if (f) this.ring.set(f.x, this.ground(f.x, f.z) + 0.06, f.z, 3);
      if (f && !this.game.player.vehicle && Math.hypot(p.x - f.x, p.z - f.z) < CORNER_R) {
        (this.game as any).interact?.offer({
          id: 'fox-den-dash-corner', x: f.x, y: 1, z: f.z, r: CORNER_R, priority: 8, hold: HOLD_S,
          label: `Hold to corner fox ${this.idx + 1}/4 - ${this.foxAge < FAST_PAY_S ? PAY.petty * 2 : PAY.petty} dollars${this.boltActive > 0 ? ' (bolting!)' : ''}`,
          act: () => this.cornerFox(),
        });
      }
      return;
    }
    if (camFar) { this.setHud(''); return; }
    const open = this.hoursOpen();
    if (!open) {
      this.setHud(`FOX DASHES ${OPEN_H}:00-${CLOSE_H}:00`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
        inter.offer({ id: 'fox-den-dash-closed', x: CX, y: 1, z: CZ, r: START_R, priority: 3,
          label: `Fox dashes ${OPEN_H}:00-${CLOSE_H}:00`, act: () => this.game.hud.toast('DEN CLOSED', `Fox dashes run ${OPEN_H}:00-${CLOSE_H}:00`) });
      }
      return;
    }
    this.ensureHen();
    this.updateHen(dt);
    if (this.cooldown > 0) { this.setHud(`FOX DEN DASH - resting (${Math.ceil(this.cooldown)}s)`); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push(this.blip);
    this.setHud(`FOX DEN DASH - corner 4 foxes, bank ${PAY.big} dollars`);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({ id: 'fox-den-dash-start', x: CX, y: 1, z: CZ, r: START_R, priority: 7,
        label: `Start fox den dash - 4 foxes, ${PAY.big} dollars`, act: () => this.startDash() });
    }
  }

  dispose() {
    this.disposed = true;
    if (this.hen) { this.group.remove(this.hen.object); this.hen = null; }
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    this.ring.remove();
    this.foxes.dispose();
    this.hud?.remove();
    delete (this.game as any).foxDenDash;
  }
}
